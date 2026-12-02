# Getting started with OrderFlow (plain-English guide)

## 1. What is this, in one paragraph?

When you buy something online, several things must happen in the right order: check the item is in stock, take the money, confirm the order, and if anything fails, undo the earlier steps (give the stock back, cancel). OrderFlow is a small backend that does exactly that, built the way large companies build it: each step is a separate worker that talks to the others through a message queue (RabbitMQ), every step can be safely retried, and nothing is ever double-charged or oversold. It has no user interface on purpose; you drive it with `curl` or the built-in Swagger page and watch the order change state.

The five ideas it demonstrates, in everyday words:

| Idea | Everyday version |
|---|---|
| **Idempotency** | If your browser sends "buy" twice because the network hiccuped, you still get one order. |
| **Transactional outbox** | Saving the order and announcing "order created" happen together or not at all, so no announcement is ever lost. |
| **Saga with compensation** | Reserve stock → charge → confirm. If the card is declined, the stock is put back automatically. |
| **Optimistic locking** | 50 people click "buy" on the last 10 units at the same instant; exactly 10 succeed. |
| **Retries + dead-letter queue** | A step that crashes is retried after 1s, 5s, 20s; if it still fails it is parked in a "needs a human" queue you can inspect and replay. |

## 2. What is in the folder?

```
orderflow/
  src/
    orders/        POST/GET orders, the state machine, the final "orders" worker
    idempotency/   the Idempotency-Key logic
    outbox/        writing events with the data + the relay that publishes them
    messaging/     RabbitMQ connection, queue names, the base class every worker extends (retries, DLQ, dedupe)
    inventory/     stock reservation with optimistic locking + its worker
    payments/      fake payment provider, webhook endpoint, signature checking + its worker
    saga/          the module that wires the three workers together
    admin/         look at / replay dead-lettered messages
    health/        GET /health
  prisma/          database schema, migrations, seed data
  test/            integration (needs Postgres) and e2e (needs Postgres + RabbitMQ) tests
  docs/DESIGN.md   the reasoning behind each design choice
```

## 3. What you need

- Node.js 22+ (`node -v`)
- Docker Desktop, running
- Nothing else. No API keys: the payment provider is simulated.

## 4. Start it, step by step

```bash
cd ~/projects/orderflow

cp .env.example .env               # defaults are fine
npm install                        # first time only
docker compose up -d postgres rabbitmq
npm run db:migrate                 # create tables (first time only)
npm run db:seed                    # 4 demo products
npm run start:dev                  # API on http://localhost:4200
```

Two web pages are now available:

- **Swagger** http://localhost:4200/docs — try every endpoint from the browser.
- **RabbitMQ management** http://localhost:15672 — login `guest` / `guest`. Click **Queues** to watch messages flow.

## 4b. The dashboard

Open **http://localhost:4200/dashboard** once the backend is running. It is a single page that talks to the same API you can call with curl:

- **Place an order**: pick a scenario email, a product and a quantity. Reuse the same Idempotency-Key to see the stored response replayed instead of a second order.
- **Products & stock**: watch stock go down on reservation and back up on compensation; `version` increments on every successful update (optimistic locking).
- **Orders**: refreshes every 2 seconds. Click *Timeline* to see the outbox events in order. For a `slow@` order, click *Provider: succeeded* to deliver the signed webhook.
- **Dead-letter queue**: a `poison@` order lands here after 3 retries (about 30 seconds). *Replay* sends it back to its queue.

## 5. The 5-minute tour (curl)

Get a product id first:

```bash
curl -s localhost:4200/products | python3 -m json.tool | head -20
export P=<paste a product id>
```

**A. Happy path.** Create an order and watch it go all the way to CONFIRMED (takes about a second):

```bash
curl -s -X POST localhost:4200/orders -H 'content-type: application/json' -H 'Idempotency-Key: tour-happy-001' \
  -d "{\"customerEmail\":\"ava@example.com\",\"items\":[{\"productId\":\"$P\",\"qty\":1}]}"
# copy the "id" from the response
curl -s localhost:4200/orders/<id> | python3 -m json.tool
```

Look at `status` (CONFIRMED) and `timeline`: `order.created → stock.reserved → payment.succeeded → order.paid → order.confirmed`. Check `GET /products`: stock went down by 1 and `version` went up by 1.

**B. Idempotency.** Run the exact same curl again (same key). You get the same response and a header `Idempotent-Replayed: true`, and no second order:

```bash
curl -si -X POST localhost:4200/orders -H 'content-type: application/json' -H 'Idempotency-Key: tour-happy-001' \
  -d "{\"customerEmail\":\"ava@example.com\",\"items\":[{\"productId\":\"$P\",\"qty\":1}]}" | grep -iE "^HTTP|idempotent"
```

Now change `qty` to 2 but keep the key: you get **422** ("key already used with a different body").

**C. Declined card → compensation.** Any email containing `fail`:

```bash
curl -s -X POST localhost:4200/orders -H 'content-type: application/json' -H 'Idempotency-Key: tour-fail-001' \
  -d "{\"customerEmail\":\"fail@example.com\",\"items\":[{\"productId\":\"$P\",\"qty\":2}]}"
curl -s localhost:4200/orders/<id> | python3 -m json.tool
```

Status is **CANCELLED**, reason `card_declined`, timeline ends with `stock.released → order.cancelled`, and `GET /products` shows the stock came back.

**D. Slow payment → webhook.** Any email containing `slow`:

```bash
curl -s -X POST localhost:4200/orders -H 'content-type: application/json' -H 'Idempotency-Key: tour-slow-001' \
  -d "{\"customerEmail\":\"slow@example.com\",\"items\":[{\"productId\":\"$P\",\"qty\":1}]}"
curl -s localhost:4200/orders/<id> | grep -o '"status":"[A-Z_]*"'      # PAYMENT_PENDING
npm run simulate:webhook -- <id>                                        # signs and posts the provider callback
curl -s localhost:4200/orders/<id> | grep -o '"status":"[A-Z_]*"'      # CONFIRMED
```

Run the simulate command a second time: the API answers `duplicate: true` and nothing changes. Edit the script to use a wrong secret and you get 401.

**E. Poison message → retries → dead-letter queue.** Any email containing `poison` makes the inventory worker throw:

```bash
curl -s -X POST localhost:4200/orders -H 'content-type: application/json' -H 'Idempotency-Key: tour-poison-001' \
  -d "{\"customerEmail\":\"poison@example.com\",\"items\":[{\"productId\":\"$P\",\"qty\":1}]}"
```

Watch the API terminal: "failed (attempt 1), retrying in 1000ms", then 5000ms, then 20000ms, then "-> DLQ". About 26 seconds later:

```bash
curl -s localhost:4200/admin/dlq | python3 -m json.tool      # shows the message, attempts: 4, lastError
curl -s -X POST localhost:4200/admin/dlq/<messageId>/replay   # sends it back to the inventory queue
```

In the RabbitMQ UI you can see `orderflow.dlq` and the `*.retry.*ms` queues fill and drain.

## 6. Everyday commands

| I want to… | Command |
|---|---|
| run unit tests (no Docker) | `npm test` |
| run the concurrency + idempotency tests (Postgres) | `npm run test:integration` |
| run the full saga tests (Postgres + RabbitMQ) | `npm run test:e2e` |
| reset products to seed values | `npm run db:seed` |
| wipe everything | `docker compose down -v` then migrate + seed again |
| run all of it in Docker | `docker compose up --build` |
| type-check | `npm run typecheck` |

## 7. Common problems

| Symptom | Fix |
|---|---|
| `Environment variable not found: DATABASE_URL` when seeding or starting | The settings file must be named exactly `.env` in the `orderflow` folder (`cp .env.example .env`). The app, the seed and the webhook script load it automatically; the example file is only a template. |
| `ECONNREFUSED 5672` at startup | RabbitMQ not up yet: `docker compose up -d rabbitmq`, wait 10s (it is slow to boot). |
| Orders stay PENDING forever | The relay or consumers are not running. Check the API log for "relay polling" and "consuming …". Is `MESSAGING_ENABLED=false` set? |
| `PRECONDITION_FAILED - inequivalent arg 'x-message-ttl'` | You changed `RETRY_DELAYS_MS`; retry queues keep old settings. Delete the `*.retry.*` queues in the RabbitMQ UI or `docker compose down -v`. |
| Port 4200 / 5435 / 5672 in use | Another project (e.g. OpsAgent uses 5433/6380). Change the port in `.env` / `docker-compose.yml`. |
| Webhook returns 401 | Signature is over `"<timestamp>.<raw body>"`; the timestamp must be within 5 minutes; secrets must match. Use `npm run simulate:webhook`. |
| `Nest can't resolve dependencies` | Start with `npm run start:dev` (ts-node), not `tsx`. |

## 8. Where next

Read `docs/DESIGN.md` for the reasoning, then try the exercises at the end of it.
