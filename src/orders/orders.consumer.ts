/**
 * Final steps of the saga, driven by payment results:
 *   payment.succeeded -> PAID -> CONFIRMED
 *   payment.failed    -> PAYMENT_FAILED -> release stock -> CANCELLED (compensation)
 * Skips events for orders that already moved on (idempotent + tolerant of replays).
 */
import { Inject, Injectable } from '@nestjs/common';
import { APP_CONFIG, AppConfig } from '../config/app.config';
import { InventoryService } from '../inventory/inventory.service';
import { BaseConsumer, IncomingEvent } from '../messaging/consumer.base';
import { RabbitService } from '../messaging/rabbit.service';
import { Events, Queues } from '../messaging/topology';
import { PrismaService, Tx } from '../prisma/prisma.service';
import { OrdersService } from './orders.service';

interface PaymentResult { orderId: string; providerRef?: string; reason?: string }

@Injectable()
export class OrdersConsumer extends BaseConsumer {
  protected readonly queue = Queues.orders;

  constructor(
    prisma: PrismaService,
    rabbit: RabbitService,
    @Inject(APP_CONFIG) config: AppConfig,
    private readonly orders: OrdersService,
    private readonly inventory: InventoryService,
  ) {
    super(prisma, rabbit, config);
  }

  protected async handle(event: IncomingEvent<PaymentResult>, tx: Tx): Promise<void> {
    const { orderId } = event.payload;
    const order = await tx.order.findUnique({ where: { id: orderId }, include: { items: true } });
    if (!order) return;

    if (event.type === Events.PaymentSucceeded) {
      if (!['STOCK_RESERVED', 'PAYMENT_PENDING'].includes(order.status)) return; // already handled
      await this.orders.transition(tx, orderId, 'PAID', { events: [{ type: Events.OrderPaid, payload: { providerRef: event.payload.providerRef } }] });
      await this.orders.transition(tx, orderId, 'CONFIRMED', { events: [{ type: Events.OrderConfirmed, payload: {} }] });
      return;
    }

    if (event.type === Events.PaymentFailed) {
      if (!['STOCK_RESERVED', 'PAYMENT_PENDING'].includes(order.status)) return;
      const reason = event.payload.reason ?? 'payment failed';
      await this.orders.transition(tx, orderId, 'PAYMENT_FAILED', { reason });
      // Compensation: give the stock back, then close the order.
      for (const item of order.items) await this.inventory.release(tx, item.productId, item.qty);
      await this.orders.transition(tx, orderId, 'CANCELLED', {
        events: [
          { type: Events.StockReleased, payload: { items: order.items.map((i) => ({ productId: i.productId, qty: i.qty })) } },
          { type: Events.OrderCancelled, payload: { reason } },
        ],
      });
    }
  }
}
