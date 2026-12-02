/**
 * Transactional outbox, read side. Every OUTBOX_POLL_MS it:
 *   1. opens a transaction and locks a batch of unpublished rows with
 *      `FOR UPDATE SKIP LOCKED` (so several relay instances never fight),
 *   2. publishes each to RabbitMQ and waits for the broker confirm,
 *   3. marks publishedAt (or increments attempts + records the error).
 *
 * Delivery is at-least-once: if the process crashes after the broker confirmed
 * but before the UPDATE commits, the row is published again on the next tick.
 * That is why consumers are idempotent (see consumer.base.ts).
 */
import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { OutboxEvent, Prisma } from '@prisma/client';
import { APP_CONFIG, AppConfig } from '../config/app.config';
import { RabbitService } from '../messaging/rabbit.service';
import { PrismaService } from '../prisma/prisma.service';

/** The subset of RabbitService the relay needs (so tests can pass a fake). */
export interface EventPublisher {
  publishEvent(routingKey: string, payload: unknown, opts: { messageId: string; type?: string; headers?: Record<string, unknown> }): Promise<void>;
}

export const MAX_PUBLISH_ATTEMPTS = 10;

@Injectable()
export class OutboxRelay implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(OutboxRelay.name);
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly rabbit: RabbitService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  onModuleInit(): void {
    if (!this.rabbit.enabled) return;
    this.timer = setInterval(() => void this.tick(this.rabbit), this.config.outboxPollMs);
    this.logger.log(`relay polling every ${this.config.outboxPollMs}ms`);
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** One polling round. Public so tests can drive it deterministically. */
  async tick(publisher: EventPublisher, batchSize = 50): Promise<{ published: number; failed: number }> {
    if (this.running) return { published: 0, failed: 0 }; // never overlap ticks
    this.running = true;
    try {
      return await this.prisma.$transaction(async (tx) => {
        const rows = await tx.$queryRaw<OutboxEvent[]>(Prisma.sql`
          SELECT * FROM "OutboxEvent"
          WHERE "publishedAt" IS NULL AND "attempts" < ${MAX_PUBLISH_ATTEMPTS}
          ORDER BY "createdAt" ASC
          LIMIT ${batchSize}
          FOR UPDATE SKIP LOCKED
        `);
        let published = 0;
        let failed = 0;
        for (const row of rows) {
          try {
            await publisher.publishEvent(row.type, row.payload, {
              messageId: row.id,
              type: row.type,
              headers: { 'x-aggregate-type': row.aggregateType, 'x-aggregate-id': row.aggregateId },
            });
            await tx.outboxEvent.update({ where: { id: row.id }, data: { publishedAt: new Date(), attempts: { increment: 1 } } });
            published++;
          } catch (err) {
            failed++;
            await tx.outboxEvent.update({
              where: { id: row.id },
              data: { attempts: { increment: 1 }, lastError: (err as Error).message.slice(0, 500) },
            });
            this.logger.warn(`publish failed for ${row.type} ${row.id}: ${(err as Error).message}`);
          }
        }
        return { published, failed };
      });
    } catch (err) {
      this.logger.error(`relay tick failed: ${(err as Error).message}`);
      return { published: 0, failed: 0 };
    } finally {
      this.running = false;
    }
  }

  pendingCount(): Promise<number> {
    return this.prisma.outboxEvent.count({ where: { publishedAt: null } });
  }
}
