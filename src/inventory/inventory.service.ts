/**
 * Stock reservation with OPTIMISTIC LOCKING.
 *
 * Instead of `SELECT ... FOR UPDATE` (pessimistic: everyone queues on the row),
 * we read the product's `version`, then run one conditional UPDATE:
 *
 *   UPDATE Product SET stock = stock - qty, version = version + 1
 *   WHERE id = ? AND version = ? AND stock >= qty
 *
 * If another request changed the row first, the version no longer matches,
 * zero rows update, and we re-read and retry. The `stock >= qty` guard means
 * stock can never go negative even under heavy concurrency.
 */
import { Injectable, Logger } from '@nestjs/common';
import { PrismaService, Tx } from '../prisma/prisma.service';

export type ReserveResult = { ok: true; attempts: number } | { ok: false; reason: 'insufficient_stock' | 'not_found' | 'contention' };

const MAX_ATTEMPTS = 8;

@Injectable()
export class InventoryService {
  private readonly logger = new Logger(InventoryService.name);

  constructor(private readonly prisma: PrismaService) {}

  async reserve(tx: Tx | PrismaService, productId: string, qty: number): Promise<ReserveResult> {
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      const product = await tx.product.findUnique({ where: { id: productId } });
      if (!product) return { ok: false, reason: 'not_found' };
      if (product.stock < qty) return { ok: false, reason: 'insufficient_stock' };

      const { count } = await tx.product.updateMany({
        where: { id: productId, version: product.version, stock: { gte: qty } },
        data: { stock: { decrement: qty }, version: { increment: 1 } },
      });
      if (count === 1) return { ok: true, attempts: attempt };
      // Someone else won the race; loop re-reads the fresh version and stock.
    }
    this.logger.warn(`reserve(${productId}, ${qty}) gave up after ${MAX_ATTEMPTS} attempts`);
    return { ok: false, reason: 'contention' };
  }

  /** Compensation: put stock back. Unconditional, but still bumps the version. */
  async release(tx: Tx | PrismaService, productId: string, qty: number): Promise<void> {
    await tx.product.update({ where: { id: productId }, data: { stock: { increment: qty }, version: { increment: 1 } } });
  }

  listProducts() {
    return this.prisma.product.findMany({ orderBy: { name: 'asc' } });
  }
}
