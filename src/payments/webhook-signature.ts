/**
 * Webhook authenticity. The provider signs `${timestamp}.${rawBody}` with a
 * shared secret (HMAC-SHA256) and sends `X-Timestamp` + `X-Signature: sha256=<hex>`.
 * We recompute and compare in constant time; the timestamp must be within 5
 * minutes so a captured request cannot be replayed later.
 * Must run on the RAW body: re-serialising parsed JSON can change byte order.
 */
import { createHmac, timingSafeEqual } from 'crypto';

export const DEFAULT_TOLERANCE_SEC = 300;

export function sign(secret: string, timestamp: number, rawBody: string | Buffer): string {
  const mac = createHmac('sha256', secret).update(`${timestamp}.`).update(rawBody).digest('hex');
  return `sha256=${mac}`;
}

export type VerifyResult = { ok: true } | { ok: false; reason: 'missing' | 'stale' | 'mismatch' | 'malformed' };

export function verify(
  secret: string,
  signatureHeader: string | undefined,
  timestampHeader: string | undefined,
  rawBody: string | Buffer,
  nowSec = Math.floor(Date.now() / 1000),
  toleranceSec = DEFAULT_TOLERANCE_SEC,
): VerifyResult {
  if (!signatureHeader || !timestampHeader) return { ok: false, reason: 'missing' };
  const ts = Number(timestampHeader);
  if (!Number.isFinite(ts)) return { ok: false, reason: 'malformed' };
  if (Math.abs(nowSec - ts) > toleranceSec) return { ok: false, reason: 'stale' };
  const expected = Buffer.from(sign(secret, ts, rawBody));
  const given = Buffer.from(signatureHeader);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return { ok: false, reason: 'mismatch' };
  return { ok: true };
}
