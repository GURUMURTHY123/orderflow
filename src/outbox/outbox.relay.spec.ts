import type { AppConfig } from '../config/app.config';
import type { RabbitService } from '../messaging/rabbit.service';
import type { PrismaService } from '../prisma/prisma.service';
import { OutboxRelay } from './outbox.relay';

/** In-memory outbox table; $queryRaw returns unpublished rows like the SQL would. */
function fakePrisma(rows: Array<{ id: string; type: string; payload: unknown; aggregateType: string; aggregateId: string; publishedAt: Date | null; attempts: number; lastError?: string | null }>) {
  const tx = {
    $queryRaw: jest.fn(async () => rows.filter((r) => r.publishedAt === null && r.attempts < 10)),
    outboxEvent: {
      update: jest.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        const r = rows.find((x) => x.id === where.id)!;
        if (data.publishedAt) r.publishedAt = data.publishedAt as Date;
        if (data.attempts) r.attempts += 1;
        if (data.lastError) r.lastError = data.lastError as string;
      }),
      count: jest.fn(async () => rows.filter((r) => r.publishedAt === null).length),
    },
  };
  const prisma = { $transaction: jest.fn(async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx)), outboxEvent: tx.outboxEvent } as unknown as PrismaService;
  return { prisma, rows };
}

const config = { outboxPollMs: 1000 } as AppConfig;
const rabbit = { enabled: false } as unknown as RabbitService;

describe('OutboxRelay.tick', () => {
  it('publishes unpublished rows in order and marks them published', async () => {
    const { prisma, rows } = fakePrisma([
      { id: 'e1', type: 'order.created', payload: { orderId: 'o1' }, aggregateType: 'Order', aggregateId: 'o1', publishedAt: null, attempts: 0 },
      { id: 'e0', type: 'stock.reserved', payload: {}, aggregateType: 'Order', aggregateId: 'o0', publishedAt: new Date(), attempts: 1 },
    ]);
    const publisher = { publishEvent: jest.fn(async () => undefined) };
    const relay = new OutboxRelay(prisma, rabbit, config);

    const result = await relay.tick(publisher);

    expect(result).toEqual({ published: 1, failed: 0 });
    expect(publisher.publishEvent).toHaveBeenCalledTimes(1);
    expect(publisher.publishEvent).toHaveBeenCalledWith('order.created', { orderId: 'o1' }, expect.objectContaining({ messageId: 'e1', type: 'order.created' }));
    expect(rows[0].publishedAt).toBeInstanceOf(Date);
    expect(rows[0].attempts).toBe(1);
  });

  it('increments attempts and records the error when publishing fails, leaving the row unpublished', async () => {
    const { prisma, rows } = fakePrisma([
      { id: 'e1', type: 'order.created', payload: {}, aggregateType: 'Order', aggregateId: 'o1', publishedAt: null, attempts: 2 },
    ]);
    const publisher = { publishEvent: jest.fn(async () => { throw new Error('broker down'); }) };
    const relay = new OutboxRelay(prisma, rabbit, config);

    expect(await relay.tick(publisher)).toEqual({ published: 0, failed: 1 });
    expect(rows[0].publishedAt).toBeNull();
    expect(rows[0].attempts).toBe(3);
    expect(rows[0].lastError).toBe('broker down');
    expect(await relay.pendingCount()).toBe(1);
  });

  it('does not run two ticks at once', async () => {
    const { prisma } = fakePrisma([{ id: 'e1', type: 't', payload: {}, aggregateType: 'Order', aggregateId: 'o1', publishedAt: null, attempts: 0 }]);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const publisher = { publishEvent: jest.fn(() => gate) };
    const relay = new OutboxRelay(prisma, rabbit, config);

    const first = relay.tick(publisher);
    const second = await relay.tick(publisher); // overlaps: must be a no-op
    expect(second).toEqual({ published: 0, failed: 0 });
    release();
    expect(await first).toEqual({ published: 1, failed: 0 });
  });
});
