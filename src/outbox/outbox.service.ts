/**
 * Transactional outbox, write side. Call `append(tx, ...)` with the SAME
 * transaction client you used for the business change. Either both the state
 * change and the event are committed, or neither is. The relay publishes later.
 *
 * Contrast with "dual write" (save to DB, then publish to the broker): if the
 * process dies between the two steps, the order exists but nobody hears about
 * it. The outbox removes that window.
 */
import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Tx } from '../prisma/prisma.service';
import { EventType } from '../messaging/topology';

export interface DomainEvent {
  aggregateType: 'Order' | 'Product' | 'Payment';
  aggregateId: string;
  type: EventType;
  payload: Record<string, unknown>;
}

@Injectable()
export class OutboxService {
  append(tx: Tx, event: DomainEvent) {
    return tx.outboxEvent.create({
      data: {
        aggregateType: event.aggregateType,
        aggregateId: event.aggregateId,
        type: event.type,
        payload: event.payload as Prisma.InputJsonValue,
      },
    });
  }

  appendMany(tx: Tx, events: DomainEvent[]) {
    return Promise.all(events.map((e) => this.append(tx, e)));
  }
}
