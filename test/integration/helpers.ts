/**
 * Boots the real Nest app against Docker Postgres with RabbitMQ DISABLED, so
 * integration tests exercise HTTP + DB + outbox writes without a broker.
 */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { AppModule } from '../../src/app.module';

export const DATABASE_URL = process.env.DATABASE_URL ?? 'postgresql://orderflow:orderflow@localhost:5435/orderflow';

export async function bootApp(env: Record<string, string> = {}): Promise<INestApplication> {
  Object.assign(process.env, { DATABASE_URL, MESSAGING_ENABLED: 'false', ...env });
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = moduleRef.createNestApplication({ rawBody: true });
  await app.init();
  return app;
}

export async function resetDb(prisma: PrismaClient): Promise<void> {
  await prisma.$executeRawUnsafe('TRUNCATE "OutboxEvent","InboxMessage","IdempotencyKey","Payment","OrderItem","Order","Product" CASCADE');
}
