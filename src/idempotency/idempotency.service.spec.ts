import { ConflictException, UnprocessableEntityException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service';
import { IdempotencyService, canonicalJson } from './idempotency.service';

describe('canonicalJson / hashRequest', () => {
  it('is independent of key order and whitespace', () => {
    const a = { items: [{ productId: 'p1', qty: 2 }], customerEmail: 'a@b.c' };
    const b = { customerEmail: 'a@b.c', items: [{ qty: 2, productId: 'p1' }] };
    expect(canonicalJson(a)).toBe(canonicalJson(b));
    expect(IdempotencyService.hashRequest(a)).toBe(IdempotencyService.hashRequest(b));
  });
  it('changes when a value changes', () => {
    expect(IdempotencyService.hashRequest({ qty: 1 })).not.toBe(IdempotencyService.hashRequest({ qty: 2 }));
  });
  it('handles arrays, null and primitives', () => {
    expect(canonicalJson([1, null, 'x', { b: 1, a: [true] }])).toBe('[1,null,"x",{"a":[true],"b":1}]');
  });
});

function fakePrisma() {
  const rows = new Map<string, { key: string; requestHash: string; responseStatus: number | null; responseBody: unknown }>();
  const idempotencyKey = {
    findUnique: jest.fn(async ({ where }: { where: { key: string } }) => rows.get(where.key) ?? null),
    create: jest.fn(async ({ data }: { data: { key: string; requestHash: string } }) => {
      if (rows.has(data.key)) throw new Prisma.PrismaClientKnownRequestError('dup', { code: 'P2002', clientVersion: 'test' });
      const row = { ...data, responseStatus: null, responseBody: null };
      rows.set(data.key, row);
      return row;
    }),
    update: jest.fn(async ({ where, data }: { where: { key: string }; data: Record<string, unknown> }) => { Object.assign(rows.get(where.key)!, data); }),
    deleteMany: jest.fn(async ({ where }: { where: { key: string; responseStatus: null } }) => { const r = rows.get(where.key); if (r && r.responseStatus === null) rows.delete(where.key); }),
  };
  return { prisma: { idempotencyKey } as unknown as PrismaService, rows };
}

describe('IdempotencyService.begin', () => {
  it('returns new for a fresh key, then replays after complete()', async () => {
    const { prisma } = fakePrisma();
    const svc = new IdempotencyService(prisma);
    expect(await svc.begin('k1', 'h1')).toEqual({ kind: 'new' });
    await svc.complete('k1', 201, { id: 'o1' });
    expect(await svc.begin('k1', 'h1')).toEqual({ kind: 'replay', status: 201, body: { id: 'o1' } });
  });

  it('rejects the same key with a different body (422)', async () => {
    const { prisma } = fakePrisma();
    const svc = new IdempotencyService(prisma);
    await svc.begin('k1', 'h1');
    await expect(svc.begin('k1', 'OTHER')).rejects.toBeInstanceOf(UnprocessableEntityException);
  });

  it('reports in-progress duplicates as 409', async () => {
    const { prisma } = fakePrisma();
    const svc = new IdempotencyService(prisma);
    await svc.begin('k1', 'h1');
    await expect(svc.begin('k1', 'h1')).rejects.toBeInstanceOf(ConflictException);
  });

  it('abandon() frees an unfinished key so the client can retry', async () => {
    const { prisma } = fakePrisma();
    const svc = new IdempotencyService(prisma);
    await svc.begin('k1', 'h1');
    await svc.abandon('k1');
    expect(await svc.begin('k1', 'h1')).toEqual({ kind: 'new' });
  });

  it('handles losing the insert race (P2002) by resolving the winner row', async () => {
    const { prisma, rows } = fakePrisma();
    const svc = new IdempotencyService(prisma);
    // Simulate: findUnique sees nothing, but by the time we insert, a winner exists.
    (prisma.idempotencyKey.findUnique as jest.Mock).mockResolvedValueOnce(null);
    rows.set('k1', { key: 'k1', requestHash: 'h1', responseStatus: 201, responseBody: { id: 'won' } });
    expect(await svc.begin('k1', 'h1')).toEqual({ kind: 'replay', status: 201, body: { id: 'won' } });
  });
});
