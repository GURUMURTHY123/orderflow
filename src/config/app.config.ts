/**
 * All environment variables are read here, once. The rest of the code injects
 * the typed AppConfig object instead of touching process.env, which keeps
 * settings discoverable and tests easy (pass a plain object).
 */
export interface AppConfig {
  port: number;
  databaseUrl: string;
  rabbitUrl: string;
  webhookSecret: string;
  /** One delay per retry attempt. After the last one the message goes to the DLQ. */
  retryDelaysMs: number[];
  outboxPollMs: number;
  messagingEnabled: boolean;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  return {
    port: Number(env.PORT ?? 4200),
    databaseUrl: env.DATABASE_URL ?? 'postgresql://orderflow:orderflow@localhost:5435/orderflow',
    rabbitUrl: env.RABBITMQ_URL ?? 'amqp://guest:guest@localhost:5672',
    webhookSecret: env.PAYMENT_WEBHOOK_SECRET ?? 'dev-webhook-secret',
    retryDelaysMs: (env.RETRY_DELAYS_MS ?? '1000,5000,20000').split(',').map((s) => Number(s.trim())).filter((n) => n > 0),
    outboxPollMs: Number(env.OUTBOX_POLL_MS ?? 500),
    messagingEnabled: (env.MESSAGING_ENABLED ?? 'true') !== 'false',
  };
}

export const APP_CONFIG = Symbol('APP_CONFIG');
