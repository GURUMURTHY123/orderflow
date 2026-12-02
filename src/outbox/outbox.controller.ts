/** Observability: how many events are waiting to be published. Should hover near 0. */
import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { OutboxRelay } from './outbox.relay';

@ApiTags('observability')
@Controller('outbox')
export class OutboxController {
  constructor(private readonly relay: OutboxRelay) {}

  @Get('pending')
  @ApiOperation({ summary: 'Number of outbox events not yet published to RabbitMQ' })
  async pending() {
    return { pending: await this.relay.pendingCount() };
  }
}
