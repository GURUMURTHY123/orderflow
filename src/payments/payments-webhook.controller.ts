/**
 * POST /payments/webhook — the provider tells us a pending payment finished.
 * 1. Verify HMAC signature + timestamp on the RAW body (rawBody: true in main.ts).
 * 2. Idempotent: if the payment is already final, answer 200 and do nothing.
 * 3. Otherwise update the Payment and append payment.succeeded/failed to the
 *    outbox in one transaction. The orders consumer completes the saga.
 */
import { BadRequestException, Body, Controller, Headers, Inject, Post, Req, UnauthorizedException } from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { z } from 'zod';
import { APP_CONFIG, AppConfig } from '../config/app.config';
import { Events } from '../messaging/topology';
import { OutboxService } from '../outbox/outbox.service';
import { PrismaService } from '../prisma/prisma.service';
import { verify } from './webhook-signature';

const WebhookBody = z.object({
  orderId: z.string().min(1),
  providerRef: z.string().min(1),
  status: z.enum(['succeeded', 'failed']),
  reason: z.string().optional(),
});

@ApiTags('payments')
@Controller('payments')
export class PaymentsWebhookController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly outbox: OutboxService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  @Post('webhook')
  @ApiOperation({ summary: 'Payment provider callback (HMAC-signed)' })
  @ApiHeader({ name: 'X-Signature', description: 'sha256=<hex hmac of "<timestamp>.<raw body>">' })
  @ApiHeader({ name: 'X-Timestamp', description: 'Unix seconds; must be within 5 minutes' })
  async webhook(@Req() req: Request & { rawBody?: Buffer }, @Body() body: unknown, @Headers('x-signature') sig?: string, @Headers('x-timestamp') ts?: string) {
    const raw = req.rawBody ?? Buffer.from(JSON.stringify(body));
    const check = verify(this.config.webhookSecret, sig, ts, raw);
    if (!check.ok) throw new UnauthorizedException(`Invalid webhook signature (${check.reason})`);

    const parsed = WebhookBody.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.message);
    const { orderId, providerRef, status, reason } = parsed.data;

    const payment = await this.prisma.payment.findUnique({ where: { orderId } });
    if (!payment || payment.providerRef !== providerRef) throw new BadRequestException('Unknown payment');
    if (payment.status !== 'PENDING') return { ok: true, duplicate: true, status: payment.status };

    await this.prisma.$transaction(async (tx) => {
      await tx.payment.update({ where: { orderId }, data: { status: status === 'succeeded' ? 'SUCCEEDED' : 'FAILED' } });
      await this.outbox.append(tx, {
        aggregateType: 'Payment',
        aggregateId: orderId,
        type: status === 'succeeded' ? Events.PaymentSucceeded : Events.PaymentFailed,
        payload: { orderId, providerRef, reason: reason ?? (status === 'failed' ? 'declined_async' : undefined) },
      });
    });
    return { ok: true, duplicate: false, status };
  }
}
