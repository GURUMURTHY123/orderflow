import { Module } from '@nestjs/common';
import { AdminController } from './admin.controller';
import { DlqService } from './dlq.service';

@Module({ controllers: [AdminController], providers: [DlqService] })
export class AdminModule {}
