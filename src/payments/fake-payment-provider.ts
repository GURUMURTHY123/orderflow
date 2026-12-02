/**
 * Stand-in for Stripe/Adyen. Deterministic so the demo is repeatable:
 *   email contains "fail" -> declined
 *   email contains "slow" -> pending; the provider will "call back" via webhook
 *   otherwise             -> succeeded
 */
import { Injectable } from '@nestjs/common';
import { randomUUID } from 'crypto';

export interface ChargeRequest { orderId: string; amountCents: number; customerEmail: string }
export interface ChargeResult { providerRef: string; status: 'succeeded' | 'failed' | 'pending'; reason?: string }

@Injectable()
export class FakePaymentProvider {
  async charge(req: ChargeRequest): Promise<ChargeResult> {
    const providerRef = `pay_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
    const email = req.customerEmail.toLowerCase();
    if (email.includes('fail')) return { providerRef, status: 'failed', reason: 'card_declined' };
    if (email.includes('slow')) return { providerRef, status: 'pending' };
    return { providerRef, status: 'succeeded' };
  }
}
