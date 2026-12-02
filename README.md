# OrderFlow

An order and payment processing service built around the patterns that keep distributed workflows correct: **idempotent APIs**, the **transactional outbox**, a **choreographed saga with compensation**, **optimistic locking** under concurrency, and **retries with a dead-letter queue**. NestJS + TypeScript, Prisma + Postgres, RabbitMQ, Swagger, Jest (unit, integration and end-to-end).

**New here? Start with [`GETTING_STARTED.md`](GETTING_STARTED.md).** Then [`docs/DESIGN.md`](docs/DESIGN.md) for the reasoning behind each decision.

## Dashboard (the frontend)

A small operator dashboard lives at **http://localhost:4200/dashboard** (the root URL redirects there). It is deliberately simple: one file, `public/index.html`, plain HTML + CSS + vanilla JavaScript, no framework and no build step. NestJS serves it as a static asset (`app.useStaticAssets` in `src/main.ts`), and the page only talks to the same REST endpoints listed below, so anything you click can also be done with curl or Swagger (`/docs`).

What it does:

- **Place an order** for one of four scenarios chosen by the email (`ok@` → CONFIRMED, `fail@` → payment declined and stock restored, `slow@` → waits for the provider webhook, `poison@` → consumer crashes, retries, dead-letters). The Idempotency-Key box lets you resend the same key and see the stored response replayed (`Idempotent-Replayed: true`).
- **Products & stock** with the optimistic-locking `version` counter, refreshed every 2 seconds.
- **Orders** with a *Timeline* button per order (the outbox events in order) and, for `slow@` orders, *Provider: succeeded / failed* buttons that deliver a correctly HMAC-signed webhook through `POST /admin/orders/:id/simulate-webhook`.
- **Dead-letter queue** with *Replay*, plus the outbox pending count.

How the page works, in three lines of code you can find in the file: `api()` wraps `fetch` and merges JSON headers; `loadOrders()` / `loadProducts()` / `loadDlq()` poll on a 2-second interval and re-render tables with template strings; `open` is a `Set` of order ids whose timeline is expanded so it survives re-renders. If you want a bigger frontend exercise, port this page to Next.js the way `projects/opsagent/apps/web` is built.

## Architecture

```
 client ──POST /orders (Idempotency-Key)──▶ OrdersController
                                              │  one Postgres transaction:
                                              ▼  INSERT Order + OrderItems + OutboxEvent(order.created)
                                        ┌──────────────┐
                                        │   Postgres   │◀──── consumers write state + InboxMessage + more OutboxEvents
                                        └──────┬───────┘
                          OutboxRelay polls    │  FOR UPDATE SKIP LOCKED
                          every 500ms          ▼
                                        ┌──────────────┐  topic exchange "orderflow.events"
                                        │   RabbitMQ   │  routing key = event type
                                        └──┬────┬────┬─┘
                    order.created ─────────┘    │    └───────── payment.succeeded / payment.failed
                          ▼                     ▼                          ▼
                 InventoryConsumer      PaymentsConsumer            OrdersConsumer
                 reserve stock          charge (fake provider)      PAID → CONFIRMED, or
                 (optimistic lock)      emit result                 release stock → CANCELLED
                          │
          failure ──▶ <queue>.retry.1000ms ──▶ .retry.5000ms ──▶ .retry.20000ms ──▶ orderflow.dlq
```

Order lifecycle: `PENDING → STOCK_RESERVED → (PAYMENT_PENDING →) PAID → CONFIRMED`, with `STOCK_FAILED`, `PAYMENT_FAILED → CANCELLED` as failure paths. Enforced by one transition table in `order-state-machine.ts`.

## Quick start

```bash
cp .env.example .env
npm install
docker compose up -d postgres rabbitmq
npm run db:migrate && npm run db:seed
npm run start:dev            # http://localhost:4200  •  Swagger http://localhost:4200/docs
```

Try it (product ids come from `GET /products`):

```bash
curl -s -X POST localhost:4200/orders -H 'content-type: application/json' -H 'Idempotency-Key: demo-0001' \
  -d '{"customerEmail":"ava@example.com","items":[{"productId":"<id>","qty":1}]}'
curl -s localhost:4200/orders/<orderId>      # watch status + timeline: created → reserved → paid → confirmed
```

Special emails drive the demo: `fail@…` → payment declined, stock released, `CANCELLED`; `slow@…` → `PAYMENT_PENDING` until `npm run simulate:webhook -- <orderId>`; `poison@…` → consumer crashes, retried 3×, lands in the DLQ (`GET /admin/dlq`).

## API

| Method | Path | Purpose |
|---|---|---|
| POST | `/orders` | Create order. Requires `Idempotency-Key`. Replays return `Idempotent-Replayed: true`; same key + different body → 422; in-flight duplicate → 409 |
| GET | `/orders`, `/orders/:id` | List; detail with payment and outbox **timeline** |
| GET | `/products` | Stock and `version` (watch it bump) |
| POST | `/payments/webhook` | Provider callback, HMAC-SHA256 over raw body + 5-minute timestamp window |
| GET | `/admin/dlq` | Peek dead-lettered messages (non-destructive) |
| POST | `/admin/dlq/:id/replay` | Send one back to its origin queue |
| POST | `/admin/orders/:id/simulate-webhook` | Demo helper used by the dashboard: signs and delivers a provider webhook (`{"status":"succeeded"\|"failed"}`) for a PAYMENT_PENDING order |
| GET | `/outbox/pending` | Unpublished events (should be ~0) |
| GET | `/health` | Postgres + RabbitMQ connectivity |
| GET | `/docs` | Swagger UI |

## Design decisions (short version)

- **Outbox, not dual-write.** Business row and event are one commit; a poller publishes with broker confirms and `FOR UPDATE SKIP LOCKED` so several relays can run. Delivery is at-least-once by design.
- **Idempotent consumers.** `InboxMessage(messageId, consumer)` is inserted in the same transaction as the handler's changes; a redelivery hits the primary key and is skipped.
- **Choreography over orchestration.** Each consumer reacts to the previous event; there is no central coordinator. Simpler here; `docs/DESIGN.md` explains when you would switch.
- **Optimistic locking.** `UPDATE … WHERE version = ? AND stock >= qty`, retry on zero rows. Proven by an integration test: 50 concurrent buyers, 10 units, exactly 10 succeed.
- **Retries via TTL queues.** Per-consumer `retry.<delay>ms` queues dead-letter back to the origin queue; the attempt counter travels in a header; the DLQ is inspected and replayed over plain AMQP.
- **One process, two roles.** API, relay and consumers share a process for simplicity; `SagaModule` is the seam to split them.

## Tests

```bash
npm test                  # 40 unit tests: state machine, idempotency, HMAC, outbox relay, retry schedule
npm run test:integration  # 9 tests vs Docker Postgres: 50-way concurrency, idempotent replay/422/409, timeline
npm run test:e2e          # 6 tests vs Postgres + RabbitMQ: happy path, compensation, stock failure, webhook, poison → DLQ → replay
```

CI runs all three (`.github/workflows/ci.yml`) with Postgres and RabbitMQ service containers.

## Environment

| Var | Default | Purpose |
|---|---|---|
| `DATABASE_URL` | `postgresql://orderflow:orderflow@localhost:5435/orderflow` | Postgres |
| `RABBITMQ_URL` | `amqp://guest:guest@localhost:5672` | Broker |
| `PAYMENT_WEBHOOK_SECRET` | `dev-webhook-secret` | HMAC secret shared with the provider |
| `RETRY_DELAYS_MS` | `1000,5000,20000` | One delay per retry; then DLQ |
| `OUTBOX_POLL_MS` | `500` | Relay interval |
| `MESSAGING_ENABLED` | `true` | `false` runs the API without RabbitMQ |

MIT
