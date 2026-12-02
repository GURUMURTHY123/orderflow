/**
 * Saga step 1: on `order.created`, reserve stock for every line. Success moves
 * the order to STOCK_RESERVED and emits `stock.reserved` (which the payments
 * consumer picks up). Any failure releases what was already taken and moves
 * the order to STOCK_FAILED. Emails containing "poison" throw on purpose so
 * you can watch the retry -> dead-letter path.
 */
import { Inject, Injectable } from '@nestjs/common';
import { APP_CONFIG, AppConfig } from '../config/app.config';
import { BaseConsumer, IncomingEvent } from '../messaging/consumer.base';
import { RabbitService } from '../messaging/rabbit.service';
import { Events, Queues } from '../messaging/topology';
import { OrdersService } from '../orders/orders.service';
import { PrismaService, Tx } from '../prisma/prisma.service';
import { InventoryService } from './inventory.service';

interface OrderCreated { orderId: string; customerEmail: string; totalCents: number; items: { productId: string; qty: number }[] }

@Injectable()
export class InventoryConsumer extends BaseConsumer {
  protected readonly queue = Queues.inventory;

  constructor(
    prisma: PrismaService,
    rabbit: RabbitService,
    @Inject(APP_CONFIG) config: AppConfig,
    private readonly inventory: InventoryService,
    private readonly orders: OrdersService,
  ) {
    super(prisma, rabbit, config);
  }

  protected async handle(event: IncomingEvent<OrderCreated>, tx: Tx): Promise<void> {
    const { orderId, items, customerEmail, totalCents } = event.payload;
    if (customerEmail.includes('poison')) throw new Error('Poison message: simulated consumer crash');

    const order = await tx.order.findUnique({ where: { id: orderId } });
    if (!order || order.status !== 'PENDING') return; // already processed or gone

    const reserved: { productId: string; qty: number }[] = [];
    for (const item of items) {
      const result = await this.inventory.reserve(tx, item.productId, item.qty);
      if (!result.ok) {
        for (const r of reserved) await this.inventory.release(tx, r.productId, r.qty);
        await this.orders.transition(tx, orderId, 'STOCK_FAILED', {
          reason: `${result.reason} for product ${item.productId}`,
          events: [{ type: Events.StockFailed, payload: { productId: item.productId, reason: result.reason } }],
        });
        return;
      }
      reserved.push(item);
    }

    await this.orders.transition(tx, orderId, 'STOCK_RESERVED', {
      events: [{ type: Events.StockReserved, payload: { customerEmail, amountCents: totalCents, items } }],
    });
  }
}
