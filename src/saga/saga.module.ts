/**
 * The "worker" half of the app: the three queue consumers that drive the order
 * saga. Kept in one module (importing Inventory, Orders and Payments) so the
 * domain modules never import each other. To run consumers as a separate
 * deployable, boot a Nest app with just Config + Prisma + Messaging + SagaModule.
 */
import { Module } from '@nestjs/common';
import { InventoryConsumer } from '../inventory/inventory.consumer';
import { InventoryModule } from '../inventory/inventory.module';
import { OrdersConsumer } from '../orders/orders.consumer';
import { OrdersModule } from '../orders/orders.module';
import { PaymentsConsumer } from '../payments/payments.consumer';
import { PaymentsModule } from '../payments/payments.module';

@Module({
  imports: [InventoryModule, OrdersModule, PaymentsModule],
  providers: [InventoryConsumer, PaymentsConsumer, OrdersConsumer],
})
export class SagaModule {}
