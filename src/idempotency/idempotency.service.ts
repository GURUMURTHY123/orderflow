/**
 * Makes POST /orders safe to retry. The client sends an `Idempotency-Key`
 * header; we remember the request hash and, once finished, the response.
 *
 *   same key + same body      -> replay the stored response (no second order)
 *   same key + different body -> 422 (client bug: reusing a key)
 *   same key, still running   -> 409 (retry in a moment)
 *
 * The race between two identical concurrent requests is settled by the
 * primary key on IdempotencyKey.key: the second INSERT fails with P2002.
 */
import { ConflictException, Injectable, UnprocessableEntityException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';

export type IdempotencyStart = { kind: 'new' } | { kind: 'replay'; status: number; body: unknown };

@Injectable()
export class IdempotencyService {
  constructor(private readonly prisma: PrismaService) {}

  /** sha256 over a canonical (key-sorted) JSON so `{a,b}` and `{b,a}` hash alike. */
  static hashRequest(body: unknown): string {
    return createHash('sha256').update(canonicalJson(body)).digest('hex');
  }

  async begin(key: string, requestHash: string): Promise<IdempotencyStart> {
    const existing = await this.prisma.idempotencyKey.findUnique({ where: { key } });
    if (existing) return this.resolveExisting(existing, requestHash);
    try {
      await this.prisma.idempotencyKey.create({ data: { key, requestHash } });
      return { kind: 'new' };
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        // Lost the race: someone inserted the same key a moment ago.
        const winner = await this.prisma.idempotencyKey.findUnique({ where: { key } });
        if (winner) return this.resolveExisting(winner, requestHash);
      }
      throw err;
    }
  }

  private resolveExisting(row: { requestHash: string; responseStatus: number | null; responseBody: Prisma.JsonValue | null }, requestHash: string): IdempotencyStart {
    if (row.requestHash !== requestHash) {
      throw new UnprocessableEntityException('Idempotency-Key was already used with a different request body');
    }
    if (row.responseStatus === null) {
      throw new ConflictException('A request with this Idempotency-Key is still being processed; retry shortly');
    }
    return { kind: 'replay', status: row.responseStatus, body: row.responseBody };
  }

  complete(key: string, status: number, body: unknown): Promise<unknown> {
    return this.prisma.idempotencyKey.update({ where: { key }, data: { responseStatus: status, responseBody: body as Prisma.InputJsonValue } });
  }

  /** The operation failed before producing a response: free the key so the client can retry. */
  abandon(key: string): Promise<unknown> {
    return this.prisma.idempotencyKey.deleteMany({ where: { key, responseStatus: null } });
  }
}

export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    return `{${Object.keys(obj).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}
