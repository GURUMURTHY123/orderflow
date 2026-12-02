/** GET /health: can we reach Postgres and RabbitMQ? Returns 503 if either is down. */
import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { RabbitService } from '../messaging/rabbit.service';
import { PrismaService } from '../prisma/prisma.service';

@ApiTags('observability')
@Controller('health')
export class HealthController {
  constructor(private readonly prisma: PrismaService, private readonly rabbit: RabbitService) {}

  @Get()
  async health() {
    const db = await this.prisma.$queryRaw`SELECT 1`.then(() => true).catch(() => false);
    const rabbit = await this.rabbit.isHealthy();
    const body = { ok: db && rabbit, db, rabbit, messagingEnabled: this.rabbit.enabled };
    if (!body.ok) throw new ServiceUnavailableException(body);
    return body;
  }
}
