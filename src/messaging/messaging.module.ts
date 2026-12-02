import { Global, Module } from '@nestjs/common';
import { OutboxController } from '../outbox/outbox.controller';
import { OutboxRelay } from '../outbox/outbox.relay';
import { OutboxService } from '../outbox/outbox.service';
import { RabbitService } from './rabbit.service';

/** Broker connection + outbox, shared by every domain module. */
@Global()
@Module({
  controllers: [OutboxController],
  providers: [RabbitService, OutboxService, OutboxRelay],
  exports: [RabbitService, OutboxService, OutboxRelay],
})
export class MessagingModule {}
