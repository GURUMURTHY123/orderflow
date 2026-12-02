/** Entrypoint: load .env, boot Nest with raw-body capture (for webhook HMAC), Swagger at /docs, listen. */
import './config/load-env';
import 'reflect-metadata';
import * as path from 'path';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module';
import { loadConfig } from './config/app.config';

async function bootstrap(): Promise<void> {
  const config = loadConfig();
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { rawBody: true });
  app.enableShutdownHooks();

  const doc = new DocumentBuilder()
    .setTitle('OrderFlow')
    .setDescription('Order and payment processing: idempotency, transactional outbox, saga, optimistic locking, retries + DLQ.')
    .setVersion('0.1.0')
    .build();
  SwaggerModule.setup('docs', app, SwaggerModule.createDocument(app, doc));

  // Tiny operator dashboard (public/index.html, vanilla JS) at /dashboard.
  // Static files are looked up relative to the process cwd (the project root).
  app.useStaticAssets(path.resolve(process.cwd(), 'public'), { prefix: '/dashboard/' });
  app.getHttpAdapter().getInstance().get('/', (_req, res) => res.redirect('/dashboard/'));

  await app.listen(config.port);
  new Logger('bootstrap').log(`OrderFlow on http://localhost:${config.port}  (dashboard: /dashboard, Swagger: /docs, messaging=${config.messagingEnabled})`);
}

bootstrap().catch((err) => {
  console.error(err);
  process.exit(1);
});
