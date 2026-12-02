/**
 * The only place that knows which order status may follow which. Every status
 * change in the app goes through assertTransition(), so an out-of-order or
 * duplicated event can never move an order backwards or skip a step.
 *
 *   PENDING ──▶ STOCK_RESERVED ──▶ PAID ──▶ CONFIRMED
 *      │              │  └──▶ PAYMENT_PENDING ──▶ PAID
 *      │              └──▶ PAYMENT_FAILED ──▶ CANCELLED   (stock released)
 *      └──▶ STOCK_FAILED
 */
import { OrderStatus } from '@prisma/client';

export const TRANSITIONS: Record<OrderStatus, readonly OrderStatus[]> = {
  PENDING: ['STOCK_RESERVED', 'STOCK_FAILED'],
  STOCK_RESERVED: ['PAYMENT_PENDING', 'PAID', 'PAYMENT_FAILED'],
  PAYMENT_PENDING: ['PAID', 'PAYMENT_FAILED'],
  PAID: ['CONFIRMED'],
  PAYMENT_FAILED: ['CANCELLED'],
  STOCK_FAILED: [],
  CONFIRMED: [],
  CANCELLED: [],
};

export class InvalidTransitionError extends Error {
  constructor(readonly from: OrderStatus, readonly to: OrderStatus) {
    super(`Invalid order transition ${from} -> ${to}`);
  }
}

export class OrderStateMachine {
  static canTransition(from: OrderStatus, to: OrderStatus): boolean {
    return TRANSITIONS[from].includes(to);
  }

  static assertTransition(from: OrderStatus, to: OrderStatus): void {
    if (!this.canTransition(from, to)) throw new InvalidTransitionError(from, to);
  }

  static isTerminal(status: OrderStatus): boolean {
    return TRANSITIONS[status].length === 0;
  }
}
