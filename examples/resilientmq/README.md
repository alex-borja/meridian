# ResilientMQ (`@resilientmq/core` 3.0.1)

```bash
npm i @resilientmq/core @meridian/events @meridian/core zod pg
npm i @resilientmq/prisma-connector @prisma/client @prisma/adapter-pg pg @meridian/postgres   # pattern 2
```

## Pattern 1: ResilientMQ as pure transport (`pattern1-transport.ts`)

- Inbound: no `store` on the consumer, so Meridian's inbox is the only dedup. The handler maps `EventMessage` to an envelope and calls `engine.process(env, { attempt: context.attempt })`.
- Outbound: Meridian's `createOutboxRelay({ store, deliverBatch })` claims rows; `deliverBatch` calls `publisher.publish(...)` on a publisher built with `instantPublish: true` (confirmed publish, no second outbox). Reject -> `{ status: "retry" }`.
- Keep `retryQueue.maxAttempts` equal to the engine's `retry.maxAttempts`.

| Outcome                         | Handler       | ResilientMQ                                              |
| :------------------------------ | :------------ | :------------------------------------------------------- |
| every final status              | returns       | ack, inbox (if any) completed                            |
| `retryable_error`               | throws        | rejected into the TTL retry queue, then DLQ              |
| `rejected` (malformed envelope) | logs, returns | ack (never retried)                                      |
| missing `messageId` (poison)    | logs, returns | ack (not retried; ResilientMQ has no non-retryable path) |

## Pattern 2: connector tables + Meridian Postgres (`pattern2-prisma-ledger.ts`)

`@resilientmq/prisma-connector` stores the _transport ledger_ (lease + fencing per delivery, tables `resilientmq_inbox_events` / `_outbox_events`, schema via `npx resilientmq-prisma init`). The recipe spreads `stores.consumerOptions` into the consumer and uses Meridian's Postgres storage (same Prisma client, same database) for convergence.

Outcomes: `rejected` (malformed envelope, non-retryable) is logged and returned, so it is acked and never retried.

Honest caveat: implementing Meridian's `InboxStore` over the connector's inbox table is **not** expressible faithfully. The connector's row is claimed by the consumer before the handler runs (status/lease/fencing token, `COMPLETED` afterwards), while `InboxStore.claim(tx, consumerId, messageId)` must insert inside the handler's domain transaction and roll back with it. Sharing the row would make every Meridian claim a duplicate (or break the lease). The two ledgers are therefore kept separate: the connector prevents concurrent execution, Meridian provides tx-atomic dedup and convergence. Cost: two inbox writes per message.
