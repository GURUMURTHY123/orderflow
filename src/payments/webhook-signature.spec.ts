import { sign, verify } from './webhook-signature';

describe('webhook signature', () => {
  const secret = 's3cret';
  const body = JSON.stringify({ orderId: 'o1', providerRef: 'pay_1', status: 'succeeded' });
  const now = 1_800_000_000;

  it('accepts a valid signature within tolerance', () => {
    const sig = sign(secret, now - 60, body);
    expect(verify(secret, sig, String(now - 60), body, now)).toEqual({ ok: true });
  });

  it('rejects a tampered body', () => {
    const sig = sign(secret, now, body);
    expect(verify(secret, sig, String(now), body.replace('succeeded', 'failed'), now)).toEqual({ ok: false, reason: 'mismatch' });
  });

  it('rejects a wrong secret', () => {
    const sig = sign('other', now, body);
    expect(verify(secret, sig, String(now), body, now)).toEqual({ ok: false, reason: 'mismatch' });
  });

  it('rejects a stale timestamp (replay protection)', () => {
    const old = now - 301;
    const sig = sign(secret, old, body);
    expect(verify(secret, sig, String(old), body, now)).toEqual({ ok: false, reason: 'stale' });
    expect(verify(secret, sig, String(old), body, now, 400)).toEqual({ ok: true }); // custom tolerance
  });

  it('rejects missing or malformed headers', () => {
    expect(verify(secret, undefined, String(now), body, now)).toEqual({ ok: false, reason: 'missing' });
    expect(verify(secret, 'sha256=abc', 'not-a-number', body, now)).toEqual({ ok: false, reason: 'malformed' });
  });

  it('binds the timestamp into the signature (moving the timestamp breaks it)', () => {
    const sig = sign(secret, now, body);
    expect(verify(secret, sig, String(now + 1), body, now)).toEqual({ ok: false, reason: 'mismatch' });
  });
});
