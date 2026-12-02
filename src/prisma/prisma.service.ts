/**
 * One shared PrismaClient for the whole app. Connected on boot, disconnected on
 * shutdown. `Tx` is the type of the client you get inside $transaction(); the
 * outbox and inbox helpers take a Tx so they join the caller's transaction.
 */
import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';
import { loadConfig } from '../config/app.config';

export type Tx = Prisma.TransactionClient;

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  constructor() {
    // Take the URL from app config (which has a localhost default) instead of
    // relying on Prisma finding DATABASE_URL in the environment by itself.
    super({ datasourceUrl: loadConfig().databaseUrl });
  }

  async onModuleInit(): Promise<void> {
    await this.$connect();
  }
  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }
}
