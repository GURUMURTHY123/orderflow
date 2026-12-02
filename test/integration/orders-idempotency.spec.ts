/** POST /orders idempotency through real HTTP + Postgres (no RabbitMQ). */
import { INestApplication } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { DATABASE_URL, bootApp, resetDb } from './helpers';

describe('POST /orders idempotency', () => {
  let app: INestApplication;
  let productId: string;
  const prisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });

  beforeAll(async () => {
    await resetDb(prisma);
    productId = (await prisma.product.create({ data: { name: 'Thermostat', priceCents: 19900, stock: 50 } })).id;
    app = await bootApp();
  });
  afterAll(async () => { await app.close(); await prisma.$disconnect(); });

  const body = () => ({ customerEmail: 'ava@example.com', items: [{ productId, qty: 2 }] });

  it('requires the header', async () => {
    await request(app.getHttpServer()).post('/orders').send(body()).expect(400);
  });

  it('creates once and replays identically for the same key + body', async () => {
    const key = 'key-replay-0001';
    const first = await request(app.getHttpServer()).post('/orders').set('Idempotency-Key', key).send(body()).expect(201);
    expect(first.headers['idempotent-replayed']).toBeUndefined();
    expect(first.body).toMatchObject({ status: 'PENDING', totalCents: 39800, customerEmail: 'ava@example.com' });

    const second = await request(app.getHttpServer()).post('/orders').set('Idempotency-Key', key).send(body()).expect(201);
    expect(second.headers['idempotent-replayed']).toBe('true');
    expect(second.body).toEqual(first.body);

    expect(await prisma.order.count()).toBe(1);
    // and exactly one order.created outbox event was written in the same transaction
    expect(await prisma.outboxEvent.count({ where: { type: 'order.created', aggregateId: first.body.id } })).toBe(1);
  });

  it('same key with a different body -> 422 and no new order', async () => {
    const key = 'key-mismatch-001';
    await request(app.getHttpServer()).post('/orders').set('Idempotency-Key', key).send(body()).expect(201);
    const res = await request(app.getHttpServer()).post('/orders').set('Idempotency-Key', key).send({ ...body(), items: [{ productId, qty: 3 }] }).expect(422);
    expect(res.body.message).toMatch(/different request body/);
    expect(await prisma.order.count()).toBe(2);
  });

  it('a failed creation frees the key so the client can retry', async () => {
    const key = 'key-retry-000001';
    await request(app.getHttpServer()).post('/orders').set('Idempotency-Key', key).send({ customerEmail: 'retry@example.com', items: [{ productId: 'nope', qty: 1 }] }).expect(404);
    await request(app.getHttpServer()).post('/orders').set('Idempotency-Key', key).send(body()).expect(201);
  });

  it('20 concurrent identical requests create exactly one order', async () => {
    const key = 'key-concurrent-01';
    const responses = await Promise.all(Array.from({ length: 20 }, () => request(app.getHttpServer()).post('/orders').set('Idempotency-Key', key).send(body())));
    const statuses = responses.map((r) => r.status).sort();
    expect(statuses.every((s) => s === 201 || s === 409)).toBe(true);
    expect(statuses.filter((s) => s === 201).length).toBeGreaterThanOrEqual(1);
    const ids = new Set(responses.filter((r) => r.status === 201).map((r) => r.body.id));
    expect(ids.size).toBe(1);
    expect(await prisma.order.count({ where: { customerEmail: 'ava@example.com' } })).toBe(4); // 1 + 1 + 1 (retry) + 1 (this)
  });

  it('GET /orders/:id returns the outbox timeline', async () => {
    const created = await request(app.getHttpServer()).post('/orders').set('Idempotency-Key', 'key-timeline-0001').send(body()).expect(201);
    const res = await request(app.getHttpServer()).get(`/orders/${created.body.id}`).expect(200);
    expect(res.body.timeline).toEqual([expect.objectContaining({ type: 'order.created', published: false })]);
  });
});
