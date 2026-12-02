import { Module } from '@nestjs/common';
import { FakePaymentProvider } from './fake-payment-provider';
import { PaymentsWebhookController } from './payments-webhook.controller';

/** Payment provider adapter + webhook endpoint. The consumer lives in SagaModule. */
@Module({ controllers: [PaymentsWebhookController], providers: [FakePaymentProvider], exports: [FakePaymentProvider] })
export class PaymentsModule {}
