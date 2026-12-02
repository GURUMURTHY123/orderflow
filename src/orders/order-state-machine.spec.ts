import { OrderStatus } from '@prisma/client';
import { InvalidTransitionError, OrderStateMachine, TRANSITIONS } from './order-state-machine';

describe('OrderStateMachine', () => {
  const valid: Array<[OrderStatus, OrderStatus]> = [
    ['PENDING', 'STOCK_RESERVED'], ['PENDING', 'STOCK_FAILED'],
    ['STOCK_RESERVED', 'PAYMENT_PENDING'], ['STOCK_RESERVED', 'PAID'], ['STOCK_RESERVED', 'PAYMENT_FAILED'],
    ['PAYMENT_PENDING', 'PAID'], ['PAYMENT_PENDING', 'PAYMENT_FAILED'],
    ['PAID', 'CONFIRMED'], ['PAYMENT_FAILED', 'CANCELLED'],
  ];
  it.each(valid)('allows %s -> %s', (from, to) => {
    expect(OrderStateMachine.canTransition(from, to)).toBe(true);
    expect(() => OrderStateMachine.assertTransition(from, to)).not.toThrow();
  });

  const invalid: Array<[OrderStatus, OrderStatus]> = [
    ['PENDING', 'PAID'], ['PENDING', 'CONFIRMED'], ['STOCK_RESERVED', 'PENDING'], ['PAID', 'PAYMENT_FAILED'],
    ['CONFIRMED', 'CANCELLED'], ['CANCELLED', 'PENDING'], ['STOCK_FAILED', 'STOCK_RESERVED'], ['PAID', 'PAID'],
  ];
  it.each(invalid)('rejects %s -> %s', (from, to) => {
    expect(OrderStateMachine.canTransition(from, to)).toBe(false);
    expect(() => OrderStateMachine.assertTransition(from, to)).toThrow(InvalidTransitionError);
  });

  it('marks exactly the three end states as terminal', () => {
    const terminal = (Object.keys(TRANSITIONS) as OrderStatus[]).filter((s) => OrderStateMachine.isTerminal(s)).sort();
    expect(terminal).toEqual(['CANCELLED', 'CONFIRMED', 'STOCK_FAILED']);
  });

  it('covers every OrderStatus in the transition table', () => {
    expect(Object.keys(TRANSITIONS).sort()).toEqual(Object.values(OrderStatus).sort());
  });
});
