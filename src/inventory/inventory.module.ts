import { Module } from '@nestjs/common';
import { InventoryService } from './inventory.service';
import { ProductsController } from './products.controller';

/** Stock data access + product list. The consumer lives in SagaModule to avoid module cycles. */
@Module({ controllers: [ProductsController], providers: [InventoryService], exports: [InventoryService] })
export class InventoryModule {}
