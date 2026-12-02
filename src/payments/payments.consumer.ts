/**
 * Saga step 2: on `stock.reserved`, charge the customer through the (fake)
 * provider and record a Payment row. Emits `payment.succeeded` / `payment.failed`
 * for the orders consumer, or moves the order to PAYMENT_PENDING when the
 * provider says "pending" (the webhook finishes it later).
 */
import { Inject, Injectable } from '@nestjs/common';
import { APP_CONFIG, AppConfig } from '../config/app.config';
import { BaseConsumer, IncomingEvent } from '../messaging/consumer.base';
import { RabbitService } from '../messaging/rabbit.service';
import { Events, Queues } from '../messaging/topology';
import { OrdersService } from '../orders/orders.service';
import { OutboxService } from '../outbox/outbox.service';
import { PrismaService, Tx } from '../prisma/prisma.service';
import { FakePaymentProvider } from './fake-payment-provider';

interface StockReserved { orderId: string; customerEmail: string; amountCents: number }

@Injectable()
export class PaymentsConsumer extends BaseConsumer {
  protected readonly queue = Queues.payments;

  constructor(
    prisma: PrismaService,
    rabbit: RabbitService,
    @Inject(APP_CONFIG) config: AppConfig,
    private readonly provider: FakePaymentProvider,
    private readonly orders: OrdersService,
    private readonly outbox: OutboxService,
  ) {
    super(prisma, rabbit, config);
  }

  protected async handle(event: IncomingEvent<StockReserved>, tx: Tx): Promise<void> {
    const { orderId, customerEmail, amountCents } = event.payload;
    const order = await tx.order.findUnique({ where: { id: orderId }, include: { payment: true } });
    if (!order || order.status !== 'STOCK_RESERVED' || order.payment) return; // already charged

    // In real life this network call would sit OUTSIDE the DB transaction with
    // an idempotency key sent to the provider; the fake provider is instant.
    const result = await this.provider.charge({ orderId, amountCents, customerEmail });

    await tx.payment.create({
      data: { orderId, providerRef: result.providerRef, amountCents, status: result.status === 'succeeded' ? 'SUCCEEDED' : result.status === 'failed' ? 'FAILED' : 'PENDING' },
    });

    if (result.status === 'pending') {
      await this.orders.transition(tx, orderId, 'PAYMENT_PENDING', { events: [{ type: Events.PaymentPending, payload: { providerRef: result.providerRef } }] });
      return;
    }
    await this.outbox.append(tx, {
      aggregateType: 'Payment',
      aggregateId: orderId,
      type: result.status === 'succeeded' ? Events.PaymentSucceeded : Events.PaymentFailed,
      payload: { orderId, providerRef: result.providerRef, reason: result.reason },
    });
  }
}
