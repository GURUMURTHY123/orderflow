import { Module } from '@nestjs/common';
import { IdempotencyService } from '../idempotency/idempotency.service';
import { OrdersController } from './orders.controller';
import { OrdersService } from './orders.service';

/** Order HTTP API + use-cases. The result consumer lives in SagaModule. */
@Module({ controllers: [OrdersController], providers: [OrdersService, IdempotencyService], exports: [OrdersService] })
export class OrdersModule {}
