/**
 * Order use-cases. createOrder() is the idempotent entry point of the saga:
 * it writes the order AND the `order.created` outbox event in one transaction,
 * then the relay + consumers take over. transition() is the single helper every
 * consumer uses to move an order forward and record the matching event.
 */
import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Order, OrderItem, OrderStatus, Payment } from '@prisma/client';
import { z } from 'zod';
import { IdempotencyService } from '../idempotency/idempotency.service';
import { Events, EventType } from '../messaging/topology';
import { OutboxService } from '../outbox/outbox.service';
import { PrismaService, Tx } from '../prisma/prisma.service';
import { OrderStateMachine } from './order-state-machine';

export const CreateOrderSchema = z.object({
  customerEmail: z.string().email(),
  items: z.array(z.object({ productId: z.string().min(1), qty: z.number().int().positive().max(100) })).min(1).max(20),
});
export type CreateOrderInput = z.infer<typeof CreateOrderSchema>;

export interface CreateOrderResult {
  status: number;
  body: unknown;
  replayed: boolean;
}

@Injectable()
export class OrdersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly outbox: OutboxService,
    private readonly idempotency: IdempotencyService,
  ) {}

  async createOrder(rawBody: unknown, idempotencyKey: string): Promise<CreateOrderResult> {
    const parsed = CreateOrderSchema.safeParse(rawBody);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
    const input = parsed.data;

    const start = await this.idempotency.begin(idempotencyKey, IdempotencyService.hashRequest(input));
    if (start.kind === 'replay') return { status: start.status, body: start.body, replayed: true };

    try {
      const order = await this.prisma.$transaction(async (tx) => {
        const products = await tx.product.findMany({ where: { id: { in: input.items.map((i) => i.productId) } } });
        const byId = new Map(products.map((p) => [p.id, p]));
        const missing = input.items.filter((i) => !byId.has(i.productId)).map((i) => i.productId);
        if (missing.length) throw new NotFoundException(`Unknown product(s): ${missing.join(', ')}`);

        const totalCents = input.items.reduce((sum, i) => sum + byId.get(i.productId)!.priceCents * i.qty, 0);
        const created = await tx.order.create({
          data: {
            customerEmail: input.customerEmail,
            totalCents,
            items: { create: input.items.map((i) => ({ productId: i.productId, qty: i.qty, priceCents: byId.get(i.productId)!.priceCents })) },
          },
          include: { items: true },
        });
        await this.outbox.append(tx, {
          aggregateType: 'Order',
          aggregateId: created.id,
          type: Events.OrderCreated,
          payload: { orderId: created.id, customerEmail: created.customerEmail, totalCents, items: input.items },
        });
        return created;
      });
      const body = toOrderDto(order);
      await this.idempotency.complete(idempotencyKey, 201, body);
      return { status: 201, body, replayed: false };
    } catch (err) {
      await this.idempotency.abandon(idempotencyKey); // let the client retry with the same key
      throw err;
    }
  }

  /**
   * Move an order to `to`, enforcing the state machine, and record events in the
   * same transaction. Returns the updated order.
   */
  async transition(tx: Tx, orderId: string, to: OrderStatus, opts: { reason?: string; events?: Array<{ type: EventType; payload: Record<string, unknown> }> } = {}) {
    const order = await tx.order.findUniqueOrThrow({ where: { id: orderId } });
    OrderStateMachine.assertTransition(order.status, to);
    const updated = await tx.order.update({ where: { id: orderId }, data: { status: to, reason: opts.reason ?? order.reason } });
    for (const e of opts.events ?? []) {
      await this.outbox.append(tx, { aggregateType: 'Order', aggregateId: orderId, type: e.type, payload: { orderId, ...e.payload } });
    }
    return updated;
  }

  async getOrder(id: string) {
    const order = await this.prisma.order.findUnique({ where: { id }, include: { items: true, payment: true } });
    if (!order) throw new NotFoundException(`Order ${id} not found`);
    const events = await this.prisma.outboxEvent.findMany({ where: { aggregateId: id }, orderBy: { createdAt: 'asc' } });
    return {
      ...toOrderDto(order),
      payment: order.payment ? { providerRef: order.payment.providerRef, status: order.payment.status, amountCents: order.payment.amountCents } : null,
      timeline: events.map((e) => ({ at: e.createdAt, type: e.type, published: e.publishedAt !== null, payload: e.payload })),
    };
  }

  async listOrders(status?: OrderStatus) {
    const orders = await this.prisma.order.findMany({ where: status ? { status } : undefined, include: { items: true }, orderBy: { createdAt: 'desc' }, take: 100 });
    return orders.map(toOrderDto);
  }
}

export function toOrderDto(o: Order & { items: OrderItem[]; payment?: Payment | null }) {
  return {
    id: o.id,
    customerEmail: o.customerEmail,
    status: o.status,
    totalCents: o.totalCents,
    reason: o.reason,
    items: o.items.map((i) => ({ productId: i.productId, qty: i.qty, priceCents: i.priceCents })),
    createdAt: o.createdAt,
    updatedAt: o.updatedAt,
  };
}
