/**
 * Names of every exchange and queue, in one place, plus the retry maths.
 *
 *   orderflow.events (topic) --routing key = event type--> consumer queues
 *   <queue>.retry.<n>ms     TTL queues; when the TTL expires the message is
 *                           dead-lettered back to <queue> via the default exchange
 *   orderflow.dlq           where a message lands after all retries failed
 */
export const EVENTS_EXCHANGE = 'orderflow.events';
export const DLQ = 'orderflow.dlq';

/** Event types (also the routing keys). */
export const Events = {
  OrderCreated: 'order.created',
  StockReserved: 'stock.reserved',
  StockFailed: 'stock.failed',
  StockReleased: 'stock.released',
  PaymentPending: 'payment.pending',
  PaymentSucceeded: 'payment.succeeded',
  PaymentFailed: 'payment.failed',
  OrderPaid: 'order.paid',
  OrderConfirmed: 'order.confirmed',
  OrderCancelled: 'order.cancelled',
} as const;
export type EventType = (typeof Events)[keyof typeof Events];

/** Consumer queues and the routing keys each one listens to. */
export const Queues = {
  inventory: { name: 'inventory.order-created', bindings: [Events.OrderCreated] },
  payments: { name: 'payments.stock-reserved', bindings: [Events.StockReserved] },
  orders: { name: 'orders.results', bindings: [Events.PaymentSucceeded, Events.PaymentFailed] },
} as const;
export type QueueDef = (typeof Queues)[keyof typeof Queues];

/** Message header names we rely on. */
export const Headers = {
  attempt: 'x-attempt',
  originQueue: 'x-origin-queue',
  originRoutingKey: 'x-origin-routing-key',
  lastError: 'x-last-error',
} as const;

export const retryQueueName = (queue: string, delayMs: number): string => `${queue}.retry.${delayMs}ms`;

/**
 * Which delay to use for a given failed attempt (0-based). Returns null when
 * the attempts are exhausted and the message must go to the DLQ.
 */
export function retryDelayFor(attempt: number, delays: number[]): number | null {
  return attempt < delays.length ? delays[attempt] : null;
}
