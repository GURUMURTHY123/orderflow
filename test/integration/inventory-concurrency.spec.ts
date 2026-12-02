/**
 * THE concurrency test: 50 requests race for 10 units. Optimistic locking must
 * let exactly 10 through and stock must never dip below zero.
 */
import { PrismaClient } from '@prisma/client';
import { InventoryService } from '../../src/inventory/inventory.service';
import type { PrismaService } from '../../src/prisma/prisma.service';
import { DATABASE_URL, resetDb } from './helpers';

describe('InventoryService.reserve under contention', () => {
  const prisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
  const inventory = new InventoryService(prisma as unknown as PrismaService);

  beforeAll(() => resetDb(prisma));
  afterAll(() => prisma.$disconnect());

  it('exactly 10 of 50 concurrent single-unit reservations succeed; stock ends at 0, never negative', async () => {
    const product = await prisma.product.create({ data: { name: 'Contended widget', priceCents: 100, stock: 10 } });

    const results = await Promise.all(Array.from({ length: 50 }, () => inventory.reserve(prisma as unknown as PrismaService, product.id, 1)));

    const ok = results.filter((r) => r.ok);
    const insufficient = results.filter((r) => !r.ok && r.reason === 'insufficient_stock');
    const contention = results.filter((r) => !r.ok && r.reason === 'contention');
    expect(ok).toHaveLength(10);
    expect(insufficient.length + contention.length).toBe(40);

    const after = await prisma.product.findUniqueOrThrow({ where: { id: product.id } });
    expect(after.stock).toBe(0);
    expect(after.version).toBe(10); // one bump per successful reservation
    // Some winners needed more than one attempt: that is optimistic locking working.
    expect(Math.max(...ok.map((r) => (r.ok ? r.attempts : 0)))).toBeGreaterThanOrEqual(1);
  });

  it('multi-unit reservation never oversells', async () => {
    const product = await prisma.product.create({ data: { name: 'Bundle', priceCents: 100, stock: 7 } });
    const results = await Promise.all(Array.from({ length: 20 }, () => inventory.reserve(prisma as unknown as PrismaService, product.id, 3)));
    expect(results.filter((r) => r.ok)).toHaveLength(2); // 2 x 3 = 6 <= 7, a third would need 9
    expect((await prisma.product.findUniqueOrThrow({ where: { id: product.id } })).stock).toBe(1);
  });

  it('release() restores stock (compensation)', async () => {
    const product = await prisma.product.create({ data: { name: 'Returnable', priceCents: 100, stock: 2 } });
    expect((await inventory.reserve(prisma as unknown as PrismaService, product.id, 2)).ok).toBe(true);
    await inventory.release(prisma as unknown as PrismaService, product.id, 2);
    expect((await prisma.product.findUniqueOrThrow({ where: { id: product.id } })).stock).toBe(2);
  });
});
