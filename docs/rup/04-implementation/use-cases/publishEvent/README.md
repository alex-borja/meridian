# Implementation · `UC-01` `publishEvent()`

<!-- prettier-ignore -->
> | [🏠️](../../../README.md) | [04 · Implementation](../../README.md) | [Specification](../../../01-requirements/03-use-case-details/publishEvent/README.md) | [Analysis](../../../02-analysis/use-cases/publishEvent/README.md) | [Design](../../../03-design/use-cases/publishEvent/README.md) | **Implementation** |
> |---|---|---|---|---|---|

**Status**: ✅ Implemented · **Verification**: Real PostgreSQL in the integration suite; in-memory store in package tests.

## Code

| Element                  | Role                                                          | Location                                                                                                                      |
| ------------------------ | ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `HandlerContext.publish` | Appends to the outbox in the handler transaction              | [`packages/events/src/engine/engine-types.ts`](../../../../../packages/events/src/engine/engine-types.ts)                     |
| `createOutboxWriter`     | `publish` / `publishMany` with stream validation              | [`packages/events/src/outbox/writer.ts`](../../../../../packages/events/src/outbox/writer.ts)                                 |
| `OutboxStore`            | Producer-side outbox port (`append`, `claim`, `settle`)       | [`packages/events/src/ports/outbox.ts`](../../../../../packages/events/src/ports/outbox.ts)                                   |
| `createOutboxRelay`      | Claim, `deliverBatch`, lease-fenced settle; edge + level loop | [`packages/events/src/outbox/relay.ts`](../../../../../packages/events/src/outbox/relay.ts)                                   |
| `InMemoryOutboxStore`    | Contract-identical memory store                               | [`packages/events/src/outbox/in-memory-outbox-store.ts`](../../../../../packages/events/src/outbox/in-memory-outbox-store.ts) |
| `PostgresOutboxStore`    | `UNNEST` batched append, `SKIP LOCKED` claim                  | [`packages/postgres/src/outbox-store.ts`](../../../../../packages/postgres/src/outbox-store.ts)                               |

## Tests

| Test                                                                                   | Covers                           | Location                                                                                                                        |
| -------------------------------------------------------------------------------------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `publish / publishMany commit atomically with the domain tx and roll back with it`     | Atomic publication, SR-01        | [`packages/events/tests/outbox.spec.ts`](../../../../../packages/events/tests/outbox.spec.ts)                                   |
| `relay delivers a batch, retries partial failures, and dead-letters after maxAttempts` | Retry and DEAD, SR-01            | [`packages/events/tests/outbox.spec.ts`](../../../../../packages/events/tests/outbox.spec.ts)                                   |
| `ctx.publish defaults to ctx.tx: deferred/failed handlers roll the outbox back`        | Handler publication, SR-02       | [`packages/events/tests/outbox.spec.ts`](../../../../../packages/events/tests/outbox.spec.ts)                                   |
| `atomic DB + outbox: a throwing handler rolls back the domain row AND the outbox rows` | Atomicity on real storage, SR-01 | [`tests/integration/postgres-outbox.integration.spec.ts`](../../../../../tests/integration/postgres-outbox.integration.spec.ts) |
| `concurrent relays over separate pools deliver every record exactly once`              | Lease fencing, SR-01             | [`tests/integration/postgres-outbox.integration.spec.ts`](../../../../../tests/integration/postgres-outbox.integration.spec.ts) |
