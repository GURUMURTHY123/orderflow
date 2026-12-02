/**
 * Dead-letter queue operations, done with the AMQP protocol itself (no
 * management-API dependency): `channel.get` pulls messages one by one WITHOUT
 * auto-ack, we read their headers, then nack+requeue everything we are not
 * replaying. Replay = ack the chosen message and send it back to its origin
 * queue with the attempt counter reset.
 * Trade-off: peeking reorders the queue slightly; fine for an admin tool.
 */
import { Injectable, NotFoundException } from '@nestjs/common';
import type { Channel, GetMessage } from 'amqplib';
import { RabbitService } from '../messaging/rabbit.service';
import { DLQ, Headers } from '../messaging/topology';

export interface DlqEntry {
  messageId: string;
  type: string;
  originQueue: string;
  attempts: number;
  lastError?: string;
  payload: unknown;
}

const PEEK_LIMIT = 200;

@Injectable()
export class DlqService {
  constructor(private readonly rabbit: RabbitService) {}

  async list(): Promise<DlqEntry[]> {
    return this.withPeek(async (msgs) => msgs.map(toEntry), () => false);
  }

  async replay(messageId: string): Promise<{ replayed: true; to: string }> {
    let target: GetMessage | undefined;
    await this.withPeek(
      async () => undefined,
      (m) => {
        if (m.properties.messageId === messageId && !target) {
          target = m;
          return true; // ack this one instead of requeueing
        }
        return false;
      },
    );
    if (!target) throw new NotFoundException(`No DLQ message with id ${messageId}`);
    const origin = String(target.properties.headers?.[Headers.originQueue]);
    const headers: Record<string, unknown> = { ...target.properties.headers, [Headers.attempt]: 0 };
    delete headers[Headers.lastError];
    await this.rabbit.sendToQueue(origin, target.content, {
      messageId: target.properties.messageId,
      type: target.properties.type,
      contentType: 'application/json',
      headers,
    });
    return { replayed: true, to: origin };
  }

  /** Pull up to PEEK_LIMIT messages, hand them to `use`, then ack the ones `shouldAck` picks and requeue the rest. */
  private async withPeek<T>(use: (msgs: GetMessage[]) => Promise<T>, shouldAck: (m: GetMessage) => boolean): Promise<T> {
    const ch: Channel = await this.rabbit.createConsumerChannel(PEEK_LIMIT);
    const msgs: GetMessage[] = [];
    try {
      for (let i = 0; i < PEEK_LIMIT; i++) {
        const m = await ch.get(DLQ, { noAck: false });
        if (!m) break;
        msgs.push(m);
      }
      const result = await use(msgs);
      for (const m of msgs) (shouldAck(m) ? ch.ack(m) : ch.nack(m, false, true));
      return result;
    } finally {
      await ch.close().catch(() => undefined);
    }
  }
}

function toEntry(m: GetMessage): DlqEntry {
  const h = m.properties.headers ?? {};
  return {
    messageId: String(m.properties.messageId),
    type: String(h[Headers.originRoutingKey] ?? m.properties.type),
    originQueue: String(h[Headers.originQueue]),
    attempts: Number(h[Headers.attempt] ?? 0),
    lastError: h[Headers.lastError] ? String(h[Headers.lastError]) : undefined,
    payload: safeJson(m.content),
  };
}

function safeJson(buf: Buffer): unknown {
  try { return JSON.parse(buf.toString('utf8')); } catch { return buf.toString('utf8'); }
}
