/**
 * Admin endpoints: inspect and replay dead-lettered messages, and (for demos)
 * act as the payment provider by sending a correctly signed webhook to our
 * own /payments/webhook. The dashboard's "Provider: succeeded/failed" buttons
 * call this; `npm run simulate:webhook` does the same from the terminal.
 */
import { BadRequestException, Body, Controller, Get, Inject, NotFoundException, Param, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { APP_CONFIG, AppConfig } from '../config/app.config';
import { sign } from '../payments/webhook-signature';
import { PrismaService } from '../prisma/prisma.service';
import { DlqService } from './dlq.service';

const SimulateBody = z.object({ status: z.enum(['succeeded', 'failed']).default('succeeded') }).default({});

@ApiTags('admin')
@Controller('admin')
export class AdminController {
  constructor(
    private readonly dlq: DlqService,
    private readonly prisma: PrismaService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  @Get('dlq')
  @ApiOperation({ summary: 'Peek at dead-lettered messages (non-destructive)' })
  list() {
    return this.dlq.list();
  }

  @Post('dlq/:id/replay')
  @ApiOperation({ summary: 'Send a dead-lettered message back to its origin queue' })
  replay(@Param('id') id: string) {
    return this.dlq.replay(id);
  }

  @Post('orders/:id/simulate-webhook')
  @ApiOperation({ summary: 'Demo helper: deliver a signed provider webhook for a PAYMENT_PENDING order' })
  async simulateWebhook(@Param('id') orderId: string, @Body() body: unknown) {
    const { status } = SimulateBody.parse(body ?? {});
    const payment = await this.prisma.payment.findFirst({ where: { orderId } });
    if (!payment) throw new NotFoundException(`Order ${orderId} has no payment yet`);

    // Sign exactly as the real provider would, then call our public endpoint,
    // so the HMAC verification path is exercised end to end.
    const raw = JSON.stringify({ orderId, providerRef: payment.providerRef, status });
    const ts = Math.floor(Date.now() / 1000);
    const res = await fetch(`http://localhost:${this.config.port}/payments/webhook`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-timestamp': String(ts), 'x-signature': sign(this.config.webhookSecret, ts, raw) },
      body: raw,
    });
    const text = await res.text();
    if (!res.ok) throw new BadRequestException(`Webhook rejected (${res.status}): ${text}`);
    return { delivered: true, status, webhookResponse: safeJson(text) };
  }
}

function safeJson(s: string): unknown {
  try { return JSON.parse(s); } catch { return s; }
}
