/**
 * Base class for every queue consumer. It gives each concrete consumer three
 * guarantees so they only have to write business logic:
 *
 * 1. Idempotency: an InboxMessage row (messageId + consumer name) is written in
 *    the SAME transaction as the handler's changes. A redelivered message hits
 *    the primary key and is skipped. "Exactly once" = at-least-once + this.
 * 2. Retries: on error the message is re-published to `<queue>.retry.<delay>ms`
 *    with an incremented x-attempt header, and the original is acked.
 * 3. Dead-lettering: after the last configured delay it goes to orderflow.dlq
 *    with the error and origin recorded in headers, for a human to replay.
 */
import { Inject, Logger, OnModuleInit } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { ConsumeMessage } from 'amqplib';
import { APP_CONFIG, AppConfig } from '../config/app.config';
import { PrismaService, Tx } from '../prisma/prisma.service';
import { RabbitService } from './rabbit.service';
import { DLQ, Headers, QueueDef, retryDelayFor, retryQueueName } from './topology';

export interface IncomingEvent<T = unknown> {
  messageId: string;
  type: string;
  payload: T;
}

export abstract class BaseConsumer implements OnModuleInit {
  protected readonly logger: Logger;
  protected abstract readonly queue: QueueDef;

  constructor(
    protected readonly prisma: PrismaService,
    protected readonly rabbit: RabbitService,
    @Inject(APP_CONFIG) protected readonly config: AppConfig,
  ) {
    this.logger = new Logger(this.constructor.name);
  }

  /** Business logic. Runs inside a transaction; throw to trigger a retry. */
  protected abstract handle(event: IncomingEvent, tx: Tx): Promise<void>;

  async onModuleInit(): Promise<void> {
    if (!this.rabbit.enabled) return;
    const ch = await this.rabbit.createConsumerChannel();
    await ch.consume(this.queue.name, async (msg) => {
      if (!msg) return;
      try {
        await this.process(msg);
        ch.ack(msg);
      } catch (err) {
        // process() only throws if even the retry/DLQ publish failed: requeue.
        this.logger.error(`could not process or park message: ${(err as Error).message}`);
        ch.nack(msg, false, true);
      }
    });
    this.logger.log(`consuming ${this.queue.name}`);
  }

  /** Exposed for tests. Returns 'handled' | 'duplicate' | 'retried' | 'dead-lettered'. */
  async process(msg: ConsumeMessage): Promise<'handled' | 'duplicate' | 'retried' | 'dead-lettered'> {
    const messageId = msg.properties.messageId ?? `${this.queue.name}:${msg.fields.deliveryTag}`;
    const type = String(msg.properties.headers?.[Headers.originRoutingKey] ?? msg.properties.type ?? msg.fields.routingKey);
    const attempt = Number(msg.properties.headers?.[Headers.attempt] ?? 0);
    const payload = JSON.parse(msg.content.toString('utf8')) as unknown;

    try {
      await this.prisma.$transaction(async (tx) => {
        // Inbox row first: a duplicate fails here with P2002 before any side effect.
        await tx.inboxMessage.create({ data: { messageId, consumer: this.queue.name } });
        await this.handle({ messageId, type, payload }, tx);
      });
      return 'handled';
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        this.logger.debug(`duplicate ${type} ${messageId} skipped`);
        return 'duplicate';
      }
      return this.park(msg, { messageId, type, attempt, error: (err as Error).message });
    }
  }

  /** Re-publish to the next retry queue, or to the DLQ when out of attempts. */
  private async park(msg: ConsumeMessage, info: { messageId: string; type: string; attempt: number; error: string }) {
    const delay = retryDelayFor(info.attempt, this.config.retryDelaysMs);
    const headers = {
      ...msg.properties.headers,
      [Headers.attempt]: info.attempt + 1,
      [Headers.originQueue]: this.queue.name,
      [Headers.originRoutingKey]: info.type,
      [Headers.lastError]: info.error.slice(0, 500),
    };
    const options = { messageId: info.messageId, type: info.type, contentType: 'application/json', headers };
    if (delay === null) {
      this.logger.error(`${info.type} ${info.messageId} failed ${info.attempt} times -> DLQ: ${info.error}`);
      await this.rabbit.sendToQueue(DLQ, msg.content, options);
      return 'dead-lettered' as const;
    }
    this.logger.warn(`${info.type} ${info.messageId} failed (attempt ${info.attempt + 1}), retrying in ${delay}ms: ${info.error}`);
    await this.rabbit.sendToQueue(retryQueueName(this.queue.name, delay), msg.content, options);
    return 'retried' as const;
  }
}
