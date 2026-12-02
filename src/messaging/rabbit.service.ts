/**
 * Thin wrapper over amqplib: one connection, one confirm-channel for
 * publishing, and one channel per consumer. Declares the whole topology on
 * boot (idempotent: assertExchange/assertQueue are no-ops if already there).
 *
 * When MESSAGING_ENABLED=false (integration tests) every method is a no-op so
 * the HTTP API can run without a broker.
 */
import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import * as amqp from 'amqplib';
import { APP_CONFIG, AppConfig } from '../config/app.config';
import { DLQ, EVENTS_EXCHANGE, Queues, retryQueueName } from './topology';

export interface PublishOptions {
  messageId: string;
  headers?: Record<string, unknown>;
  type?: string;
}

@Injectable()
export class RabbitService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RabbitService.name);
  private connection?: amqp.ChannelModel;
  private publisher?: amqp.ConfirmChannel;
  private readonly consumerChannels: amqp.Channel[] = [];

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  get enabled(): boolean {
    return this.config.messagingEnabled;
  }

  async onModuleInit(): Promise<void> {
    if (!this.enabled) {
      this.logger.warn('MESSAGING_ENABLED=false: RabbitMQ disabled, consumers and relay will not run');
      return;
    }
    this.connection = await amqp.connect(this.config.rabbitUrl);
    this.connection.on('error', (err) => this.logger.error(`connection error: ${err.message}`));
    this.publisher = await this.connection.createConfirmChannel();
    await this.declareTopology(this.publisher);
    this.logger.log('RabbitMQ connected and topology declared');
  }

  /** Exchanges, consumer queues + bindings, per-queue retry queues, DLQ. */
  private async declareTopology(ch: amqp.Channel): Promise<void> {
    await ch.assertExchange(EVENTS_EXCHANGE, 'topic', { durable: true });
    await ch.assertQueue(DLQ, { durable: true });
    for (const q of Object.values(Queues)) {
      await ch.assertQueue(q.name, { durable: true });
      for (const key of q.bindings) await ch.bindQueue(q.name, EVENTS_EXCHANGE, key);
      for (const delay of this.config.retryDelaysMs) {
        // Expired messages are dead-lettered to the default exchange ('') with
        // routing key = the origin queue name, i.e. straight back to that queue.
        await ch.assertQueue(retryQueueName(q.name, delay), {
          durable: true,
          messageTtl: delay,
          deadLetterExchange: '',
          deadLetterRoutingKey: q.name,
        });
      }
    }
  }

  /** Publish to the events exchange and wait for the broker's confirm. */
  async publishEvent(routingKey: string, payload: unknown, opts: PublishOptions): Promise<void> {
    if (!this.publisher) throw new Error('RabbitMQ not connected');
    this.publisher.publish(EVENTS_EXCHANGE, routingKey, Buffer.from(JSON.stringify(payload)), {
      persistent: true,
      contentType: 'application/json',
      messageId: opts.messageId,
      type: opts.type ?? routingKey,
      timestamp: Math.floor(Date.now() / 1000),
      headers: opts.headers,
    });
    await this.publisher.waitForConfirms();
  }

  /** Send directly to a named queue (retry queues, DLQ, replay) via the default exchange. */
  async sendToQueue(queue: string, content: Buffer, options: amqp.Options.Publish): Promise<void> {
    if (!this.publisher) throw new Error('RabbitMQ not connected');
    this.publisher.sendToQueue(queue, content, { persistent: true, ...options });
    await this.publisher.waitForConfirms();
  }

  /** A dedicated channel for one consumer, with bounded prefetch. */
  async createConsumerChannel(prefetch = 10): Promise<amqp.Channel> {
    if (!this.connection) throw new Error('RabbitMQ not connected');
    const ch = await this.connection.createChannel();
    await ch.prefetch(prefetch);
    this.consumerChannels.push(ch);
    return ch;
  }

  async isHealthy(): Promise<boolean> {
    if (!this.enabled) return true;
    try {
      const ch = await this.connection?.createChannel();
      await ch?.checkQueue(DLQ);
      await ch?.close();
      return true;
    } catch {
      return false;
    }
  }

  async onModuleDestroy(): Promise<void> {
    for (const ch of this.consumerChannels) await ch.close().catch(() => undefined);
    await this.publisher?.close().catch(() => undefined);
    await this.connection?.close().catch(() => undefined);
  }
}
