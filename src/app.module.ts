/**
 * Root module. One process hosts the HTTP API, the outbox relay and all three
 * consumers. To split them into separate deployables you would create two
 * entrypoints that import subsets: `ApiModule` (controllers only) and
 * `WorkerModule` (relay + consumers); the code needs no other change.
 */
import { Global, Module } from '@nestjs/common';
import { AdminModule } from './admin/admin.module';
import { APP_CONFIG, loadConfig } from './config/app.config';
import { HealthController } from './health/health.controller';
import { InventoryModule } from './inventory/inventory.module';
import { MessagingModule } from './messaging/messaging.module';
import { OrdersModule } from './orders/orders.module';
import { PaymentsModule } from './payments/payments.module';
import { PrismaModule } from './prisma/prisma.module';
import { SagaModule } from './saga/saga.module';

@Global()
@Module({ providers: [{ provide: APP_CONFIG, useFactory: () => loadConfig() }], exports: [APP_CONFIG] })
export class ConfigModule {}

@Module({
  imports: [ConfigModule, PrismaModule, MessagingModule, InventoryModule, OrdersModule, PaymentsModule, SagaModule, AdminModule],
  controllers: [HealthController],
})
export class AppModule {}
