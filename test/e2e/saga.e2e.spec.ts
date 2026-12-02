/**
 * Full saga against Docker Postgres + RabbitMQ: HTTP -> outbox -> relay ->
 * consumers -> final state. Retry delays are shortened so the poison-message
 * path (3 retries then DLQ) completes in a couple of seconds.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { sign } from '../../src/payments/webhook-signature';
import { resetDb } from '../integration/helpers';
import { DLQ, Queues, retryQueueName } from '../../src/messaging/topology';

const DATABASE_URL = process.env.DATABASE_URL ?? 'postgresql://orderflow:orderflow@localhost:5435/orderflow';
const RABBITMQ_URL = process.env.RABBITMQ_URL ?? 'amqp://guest:guest@localhost:5672';

async function waitFor<T>(fn: () => Promise<T>, pred: (v: T) => boolean, timeoutMs = 20000, everyMs = 200): Promise<T> {
  const start = Date.now();
  for (;;) {
    const v = await fn();
    if (pred(v)) return v;
    if (Date.now() - start > timeoutMs) throw new Error(`timed out waiting; last value: ${JSON.stringify(v).slice(0, 300)}`);
    await new Promise((r) => setTimeout(r, everyMs));
  }
}

describe('order saga (e2e)', () => {
  let app: INestApplication;
  let productId: string;
  const prisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
  const http = () => request(app.getHttpServer());
  const order = (id: string) => http().get(`/orders/${id}`).then((r) => r.body as { status: string; reason: string | null; payment: { providerRef: string; status: string } | null });
  const create = (email: string, qty = 1, key = `e2e-${Date.now()}-${Math.random()}`) =>
    http().post('/orders').set('Idempotency-Key', key).send({ customerEmail: email, items: [{ productId, qty }] }).expect(201).then((r) => r.body.id as string);

  beforeAll(async () => {
    Object.assign(process.env, { DATABASE_URL, RABBITMQ_URL, MESSAGING_ENABLED: 'true', RETRY_DELAYS_MS: '200,400,800', OUTBOX_POLL_MS: '100', PAYMENT_WEBHOOK_SECRET: 'e2e-secret' });
    await resetDb(prisma);
    await purgeQueues();
    productId = (await prisma.product.create({ data: { name: 'E2E gadget', priceCents: 5000, stock: 10 } })).id;
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication({ rawBody: true });
    await app.init();
  });
  afterAll(async () => { await app.close(); await prisma.$disconnect(); });

  it('health reports db and rabbit up', async () => {
    const res = await http().get('/health').expect(200);
    expect(res.body).toMatchObject({ ok: true, db: true, rabbit: true });
  });

  it('happy path: PENDING -> CONFIRMED, stock decremented, timeline complete, outbox drained', async () => {
    const id = await create('ava@example.com', 2);
    const final = await waitFor(() => order(id), (o) => o.status === 'CONFIRMED');
    expect(final.payment?.status).toBe('SUCCEEDED');
    expect((await prisma.product.findUniqueOrThrow({ where: { id: productId } })).stock).toBe(8);

    const timeline = (await http().get(`/orders/${id}`)).body.timeline.map((e: { type: string }) => e.type);
    expect(timeline).toEqual(['order.created', 'stock.reserved', 'payment.succeeded', 'order.paid', 'order.confirmed']);
    await waitFor(() => http().get('/outbox/pending').then((r) => r.body.pending as number), (n) => n === 0);
  });

  it('payment failure: compensation releases stock and cancels the order', async () => {
    const before = (await prisma.product.findUniqueOrThrow({ where: { id: productId } })).stock;
    const id = await create('fail@example.com', 3);
    const final = await waitFor(() => order(id), (o) => o.status === 'CANCELLED');
    expect(final.reason).toBe('card_declined');
    expect(final.payment?.status).toBe('FAILED');
    expect((await prisma.product.findUniqueOrThrow({ where: { id: productId } })).stock).toBe(before);
    const timeline = (await http().get(`/orders/${id}`)).body.timeline.map((e: { type: string }) => e.type);
    expect(timeline).toEqual(['order.created', 'stock.reserved', 'payment.failed', 'stock.released', 'order.cancelled']);
  });

  it('insufficient stock: STOCK_FAILED with reason, nothing reserved', async () => {
    const before = (await prisma.product.findUniqueOrThrow({ where: { id: productId } })).stock;
    const id = await create('big@example.com', 99);
    const final = await waitFor(() => order(id), (o) => o.status === 'STOCK_FAILED');
    expect(final.reason).toMatch(/insufficient_stock/);
    expect((await prisma.product.findUniqueOrThrow({ where: { id: productId } })).stock).toBe(before);
  });

  it('slow payment: waits in PAYMENT_PENDING until a signed webhook, then CONFIRMED; bad signatures rejected; duplicate webhook is a no-op', async () => {
    const id = await create('slow@example.com', 1);
    const pending = await waitFor(() => order(id), (o) => o.status === 'PAYMENT_PENDING');
    expect(pending.payment?.status).toBe('PENDING');

    const body = JSON.stringify({ orderId: id, providerRef: pending.payment!.providerRef, status: 'succeeded' });
    const ts = Math.floor(Date.now() / 1000);
    await http().post('/payments/webhook').set('content-type', 'application/json').set('x-timestamp', String(ts)).set('x-signature', 'sha256=deadbeef').send(body).expect(401);
    await http().post('/payments/webhook').set('content-type', 'application/json').set('x-timestamp', String(ts - 999)).set('x-signature', sign('e2e-secret', ts - 999, body)).send(body).expect(401);

    const ok = await http().post('/payments/webhook').set('content-type', 'application/json').set('x-timestamp', String(ts)).set('x-signature', sign('e2e-secret', ts, body)).send(body).expect(201);
    expect(ok.body).toMatchObject({ ok: true, duplicate: false });
    const final = await waitFor(() => order(id), (o) => o.status === 'CONFIRMED');
    expect(final.payment?.status).toBe('SUCCEEDED');

    const dup = await http().post('/payments/webhook').set('content-type', 'application/json').set('x-timestamp', String(ts)).set('x-signature', sign('e2e-secret', ts, body)).send(body).expect(201);
    expect(dup.body).toMatchObject({ ok: true, duplicate: true });
  });

  it('poison message: retried 3 times then dead-lettered; replay from the DLQ works once fixed', async () => {
    const id = await create('poison@example.com', 1);
    const dlq = await waitFor(
      () => http().get('/admin/dlq').then((r) => r.body as Array<{ messageId: string; type: string; originQueue: string; attempts: number; lastError?: string; payload: { orderId: string } }>),
      (list) => list.some((m) => m.payload.orderId === id),
      30000,
    );
    const entry = dlq.find((m) => m.payload.orderId === id)!;
    expect(entry).toMatchObject({ type: 'order.created', originQueue: 'inventory.order-created', attempts: 4 }); // 1 first try + 3 retries
    expect(entry.lastError).toMatch(/Poison message/);
    expect((await order(id)).status).toBe('PENDING');

    // Replay re-delivers to the origin queue with the attempt counter reset. The payload still
    // says "poison", so it fails 3 more times and lands in the DLQ again: proves the round trip.
    const replay = await http().post(`/admin/dlq/${entry.messageId}/replay`).expect(201);
    expect(replay.body).toEqual({ replayed: true, to: 'inventory.order-created' });
    const back = await waitFor(
      () => http().get('/admin/dlq').then((r) => r.body as Array<{ messageId: string; attempts: number }>),
      (list) => list.some((m) => m.messageId === entry.messageId && m.attempts === 4),
      30000,
    );
    expect(back.length).toBeGreaterThan(0);
  });
});

/** Empty every queue so a previous run's messages cannot leak into this one. */
async function purgeQueues(): Promise<void> {
  const amqp = await import('amqplib');
  const conn = await amqp.connect(RABBITMQ_URL);
  const ch = await conn.createChannel();
  const names = [DLQ, ...Object.values(Queues).flatMap((q) => [q.name, ...[200, 400, 800].map((d) => retryQueueName(q.name, d))])];
  for (const name of names) {
    await ch.assertQueue(name, name.includes('.retry.') ? { durable: true, messageTtl: Number(name.match(/(\d+)ms$/)![1]), deadLetterExchange: '', deadLetterRoutingKey: name.split('.retry.')[0] } : { durable: true }).catch(() => undefined);
    await ch.purgeQueue(name).catch(() => undefined);
  }
  await ch.close();
  await conn.close();
}
