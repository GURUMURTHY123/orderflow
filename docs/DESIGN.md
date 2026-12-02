# OrderFlow — Design

## 1. Goal

Show, in a few hundred lines of readable TypeScript, how a production order pipeline stays correct when networks fail, processes crash, and many users act at once. Every module maps to one distributed-systems concern.

## 2. State machine

```
                 ┌────────────────┐
                 │    PENDING     │  order row written + order.created in outbox (same tx)
                 └───────┬────────┘
        stock ok         │          stock short / unknown product
    ┌────────────────────┴───────────────────┐
    ▼                                        ▼
┌──────────────┐                      ┌──────────────┐
│STOCK_RESERVED│                      │ STOCK_FAILED │ (terminal)
└──────┬───────┘                      └──────────────┘
       │ charge()
       ├── pending ──▶ PAYMENT_PENDING ──webhook──┐
       │                      │                   │
       ├── succeeded ─────────┼───────────────────┴──▶ PAID ──▶ CONFIRMED (terminal)
       │                      │
       └── failed ────────────┴──▶ PAYMENT_FAILED ──release stock──▶ CANCELLED (terminal)
```

`OrderStateMachine.assertTransition(from, to)` is called by every writer. A stale or duplicated event can therefore never move an order backwards; it is skipped with a log line. The table is the spec and the unit test enumerates it.

## 3. Outbox vs dual-write

**Dual write** (what beginners do): `await db.save(order); await broker.publish(event)`. Two failure windows:
1. Save succeeds, process dies before publish → order exists, nobody processes it.
2. Publish succeeds, save fails (or is rolled back) → downstream acts on an order that does not exist.

**Outbox**: the event is a row in the same transaction as the business change. A relay reads unpublished rows, publishes with **publisher confirms**, marks them published. Failure windows now only produce **duplicates** (relay dies after confirm, before the UPDATE), never loss. Duplicates are handled by idempotent consumers (section 6). This is the practical route to "effectively once".

Implementation notes:
- `SELECT … FOR UPDATE SKIP LOCKED LIMIT 50`: several relay instances can run; each grabs different rows; a crashed relay's lock disappears with its connection.
- Ordering: rows are published in `createdAt` order per batch. Cross-aggregate global ordering is not promised (and rarely needed). If you need per-order ordering guarantees end-to-end, partition by `aggregateId` (Kafka) or use a single consumer per queue.
- Retention: published rows are kept for the timeline endpoint; a cron would archive rows older than N days.

## 4. Choreography vs orchestration

This project uses **choreography**: each service reacts to the previous event (`order.created → stock.reserved → payment.succeeded → order.confirmed`). No central brain.

| | Choreography | Orchestration |
|---|---|---|
| Coupling | Services know only event names | Orchestrator knows every step |
| Adding a step | Bind a new consumer | Edit the orchestrator |
| Visibility | Harder: read the timeline | Easy: orchestrator holds state |
| Cycles / complex branching | Gets messy fast | Natural |

Switch to orchestration (e.g. Temporal, a `SagaOrchestrator` table) when the flow has more than ~5 steps, needs timeouts ("cancel if not paid in 15 min") or human steps. Here the outbox timeline endpoint gives back most of the lost visibility.

## 5. Optimistic vs pessimistic locking

Pessimistic: `SELECT … FOR UPDATE` then update. Correct, but every buyer of the same product waits in line, and long transactions hold locks across network calls.

Optimistic (used here): read `version`, then

```sql
UPDATE "Product" SET stock = stock - $qty, version = version + 1
WHERE id = $id AND version = $seenVersion AND stock >= $qty
```

Zero rows updated means someone else changed the row first: re-read, retry (bounded). The `stock >= qty` guard makes overselling impossible even without the version check; the version check makes the retry logic explicit and testable (`version` ends at exactly the number of successful reservations).

Isolation level: Postgres default `READ COMMITTED` is enough because correctness comes from the conditional UPDATE, not from the read. Under `REPEATABLE READ` you would see serialization errors instead of zero-row updates and would retry the same way.

Real systems add: a `Reservation` row with an expiry (release if the order never completes), and per-warehouse stock.

## 6. "Exactly once" is a myth; at-least-once + idempotency is the practice

Brokers can redeliver (consumer crashed after processing, before ack). Relays can republish (section 3). So every consumer must tolerate the same message twice:

```
BEGIN
  INSERT INTO InboxMessage(messageId, consumer)   -- PK violation on duplicate → skip
  … handler's business writes …
  INSERT INTO OutboxEvent(...)                    -- the next event, same tx
COMMIT
```

Three layers of protection, cheapest first: the inbox PK, the state machine (stale events cannot apply), and natural idempotency in handlers (`if order.status !== 'STOCK_RESERVED' return`).

The one place we cannot wrap in a transaction is the external payment call. In production you send the provider your own idempotency key (`orderId`) so a retried charge is not a second charge; the fake provider is instant so the demo keeps the call inside the transaction and documents the difference.

## 7. Retry and dead-letter topology

```
inventory.order-created ──fail──▶ inventory.order-created.retry.1000ms  (TTL 1s,  DLX='' , DLRK=inventory.order-created)
                          ──fail──▶ inventory.order-created.retry.5000ms  (TTL 5s)
                          ──fail──▶ inventory.order-created.retry.20000ms (TTL 20s)
                          ──fail──▶ orderflow.dlq   (x-attempt=4, x-last-error, x-origin-queue)
```

- Why not `nack(requeue=true)`? Immediate redelivery hammers a failing dependency and blocks the queue head.
- Why TTL queues and not a delayed-message plugin? Zero plugins; works on any RabbitMQ.
- Why per-origin retry queues? Dead-lettering routes by a fixed routing key per queue; one retry queue per (origin, delay) keeps the message going back to the right consumer.
- DLQ handling is plain AMQP `basic.get` + `nack(requeue)` for peeking and `ack` + `sendToQueue(origin)` for replay. Simple, no management-API dependency, fine for an admin tool; a production UI would use the management API or a small DLQ browser.

## 8. Idempotent HTTP

`Idempotency-Key` (Stripe's convention): store `hash(body)` and the final response. Three outcomes: replay, 422 on body mismatch, 409 while in flight. The PK on the key settles concurrent duplicates; a failed creation deletes the key so the client can retry. Keys should expire (24h) in production.

## 9. Webhook security

HMAC-SHA256 over `"<timestamp>.<raw body>"`, constant-time compare, 5-minute window. Computed on the **raw bytes** (`rawBody: true` in Nest), never on re-serialised JSON. Verified in unit tests for tamper, wrong secret, stale timestamp and moved timestamp.

## 10. What is deliberately left out (good exercises)

1. Reservation expiry: release stock if an order is not paid within 15 minutes (a cron + state machine rule).
2. Orchestration: rewrite the saga with an explicit `SagaInstance` table and compare.
3. Split API and workers into two processes (`SagaModule` is the seam); add a second consumer instance and prove `SKIP LOCKED` + prefetch share the work.
4. Observability: OpenTelemetry trace id carried in message headers across all three consumers.
5. Swap RabbitMQ for Kafka: per-order ordering via partition key; retries become a retry topic; the inbox table stays.
