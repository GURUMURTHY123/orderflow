/**
 * HTTP surface for orders. POST requires an Idempotency-Key header; a replayed
 * response carries `Idempotent-Replayed: true` so clients (and tests) can tell.
 */
import { BadRequestException, Body, Controller, Get, Headers, Param, Post, Query, Res } from '@nestjs/common';
import { ApiBody, ApiHeader, ApiOperation, ApiProperty, ApiQuery, ApiResponse, ApiTags } from '@nestjs/swagger';
import { OrderStatus } from '@prisma/client';
import type { Response } from 'express';
import { OrdersService } from './orders.service';

class OrderItemDto {
  @ApiProperty({ example: 'prod_...' }) productId!: string;
  @ApiProperty({ example: 2, minimum: 1 }) qty!: number;
}
class CreateOrderDto {
  @ApiProperty({ example: 'ava@example.com', description: 'Contains "fail" -> payment fails; contains "slow" -> payment waits for the webhook; contains "poison" -> consumer crashes (retry/DLQ demo)' })
  customerEmail!: string;
  @ApiProperty({ type: [OrderItemDto] }) items!: OrderItemDto[];
}

@ApiTags('orders')
@Controller('orders')
export class OrdersController {
  constructor(private readonly orders: OrdersService) {}

  @Post()
  @ApiOperation({ summary: 'Create an order (idempotent)' })
  @ApiHeader({ name: 'Idempotency-Key', required: true, description: 'Unique per logical request; reuse to safely retry' })
  @ApiBody({ type: CreateOrderDto })
  @ApiResponse({ status: 201, description: 'Created (or replayed with Idempotent-Replayed: true)' })
  @ApiResponse({ status: 409, description: 'Same key still in progress' })
  @ApiResponse({ status: 422, description: 'Same key, different body' })
  async create(@Body() body: unknown, @Headers('idempotency-key') key: string | undefined, @Res({ passthrough: true }) res: Response) {
    if (!key || key.length < 8 || key.length > 128) throw new BadRequestException('Idempotency-Key header is required (8-128 chars)');
    const result = await this.orders.createOrder(body, key);
    res.status(result.status);
    if (result.replayed) res.setHeader('Idempotent-Replayed', 'true');
    return result.body;
  }

  @Get()
  @ApiQuery({ name: 'status', enum: OrderStatus, required: false })
  list(@Query('status') status?: OrderStatus) {
    return this.orders.listOrders(status || undefined);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Order with payment and event timeline' })
  get(@Param('id') id: string) {
    return this.orders.getOrder(id);
  }
}
