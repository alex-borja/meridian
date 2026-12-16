# @meridian/events

Transport-agnostic, consumer-side convergence engine: inbox dedup, out-of-order convergence (`state` / `ordered` / `idempotent`), durable deferrals with a lease-fenced drainer, and a deduplicated dead-letter queue. Every write shares ONE domain transaction with your handler.

Part of [Meridian](https://github.com/meridian-toolkit/meridian). Work in progress (0.3.0).

## Define events

```ts
import { defineEvent, createEventEngine, createInMemoryStorage } from "@meridian/events";

const userChanged = defineEvent({
  type: "user.changed",
  mode: "state", // version-first, occurredAt fallback, delete-wins on ties
  schema: UserSchema, // any Standard Schema v1 (zod, valibot, arktype...)
  entity: (p) => ({ type: "user", id: p.id }),
  version: (p) => p.version, // optional; immune to producer clock skew
  operation: (p) => (p.deleted ? "delete" : "upsert"),
  schemaVersion: 2,
  upcast: (raw, from) => migrate(raw, from), // applied once, before validation
});

const orderStep = defineEvent({
  type: "order.step",
  mode: "ordered", // contiguous per (entity, aspect); gaps park on `#seq:<aspect>:<N-1>`
  aspect: "status",
  schema: StepSchema,
  entity: (p) => ({ type: "order", id: p.orderId }),
  sequence: (p) => p.seq,
});
// mode "idempotent": messageId dedup only (additive / delta events).
```

## Process

```ts
const engine = createEventEngine({
  consumerId: "billing",
  storage: createInMemoryStorage() /* or a Postgres storage */,
})
  .handle(userChanged, async (payload, ctx) => {
    await db.users.upsert(payload, { tx: ctx.tx }); // same tx as inbox/watermarks
  })
  .handle(orderStep, async (payload, ctx) => {
    if (!(await db.customers.exists(payload.customerId, { tx: ctx.tx }))) {
      ctx.deferUntil(`customer:${payload.customerId}`); // rolls back, parks the RAW envelope
    }
    ctx.fulfill(`order:${payload.orderId}:ready`); // wakes parked events on commit
  });

await engine.start(); // deferral drainer (notifier edge + level sweep)
const result = await engine.process(envelope, { attempt: deliveryCount });
await engine.stop(); // drains, unsubscribes, closes the notifier
```

`processBatch(envelopes, { concurrency })` keeps input order and isolates items. `drainOnce()` runs one deterministic drainer pass (tests, cron/serverless). `health()` reports `ok | degraded | stopped`.

## DispatchResult -> transport ack

| `status`          | Meaning                                                                                        | Ack?                   |
| :---------------- | :--------------------------------------------------------------------------------------------- | :--------------------- |
| `applied`         | Handler ran, tx committed                                                                      | ack                    |
| `duplicate`       | messageId already committed, or ordered `sequence <= last applied`                             | ack                    |
| `stale_ignored`   | Older than the watermark                                                                       | ack                    |
| `ignored`         | Unknown event type dropped by `unknownEventPolicy: "ignore"` (nothing stored)                  | ack                    |
| `tombstoned`      | Entity deleted at a newer-or-equal position                                                    | ack                    |
| `deferred`        | Parked durably; the drainer replays it                                                         | ack                    |
| `dead_lettered`   | Poison, attempts exhausted, or redelivery of an already-DEAD deferral; stored in the DLQ       | ack                    |
| `rejected`        | Malformed envelope (empty `messageId`): `NonRetryableError` `INVALID_ENVELOPE`, nothing stored | ack + alert (HTTP 400) |
| `retryable_error` | Transient failure (`result.error`)                                                             | nack / redeliver       |

## Dead letters

```ts
const page = await engine.deadLetters.list({ limit: 20 });
await engine.deadLetters.replay(page.items[0].id); // upcast + validate + strategy + handler
await engine.deadLetters.replayBatch({ limit: 100 }); // per-item results, never aborts
```

Replaying a dead letter that defers again REVIVES its DEAD deferral (attempts reset, re-parked), so it drains once its key is fulfilled. Live redeliveries of a DEAD deferral return `dead_lettered`.

`StateConvergenceStrategy` defaults to `resurrect: true` (an upsert strictly newer than a tombstone applies); pass `resurrect: false` for permanent deletes.

Hooks (`onDecision`, `onError`, `onDeferred`, `onDeadLetter`) run after the decision is final; their errors are logged and never affect results or committed state.

License: MIT
