# Meridian > Architectural Decisions

<!-- prettier-ignore -->
> | [🏠️](../README.md) | [05 · Quality](README.md) | **Decisions** | [Traceability](traceability.csv) |
> |---|---|---|---|

## DEC-01 Four acyclic packages; transports are recipes

- **Context**: A toolkit embedded in diverse services must stay modular and avoid circular dependencies (`SR-10`, `SR-14`).
- **Decision**: `core` <- `events` <- `postgres`, `testing`; transports call `engine.process(envelope)` from `examples/` and are never packages.
- **Consequences**: The engine never depends on a driver, validator or transport client; unused packages cost nothing.
- **Status**: Implemented
- **Evidence**: `03-design/components/components.puml`, `03-design/modular-design-evaluation.md`, `tests/architecture/dependency-graph.spec.ts`, `examples/shared/engine.ts`

## DEC-02 Transport-agnostic engine returning `DispatchResult`

- **Context**: Every transport needs one rule to acknowledge or redeliver (`SR-06`).
- **Decision**: `process(envelope)` never throws; each outcome is one of `applied`, `duplicate`, `stale_ignored`, `ignored`, `tombstoned`, `deferred`, `dead_lettered`, `retryable_error`.
- **Consequences**: Recipes map statuses to their carrier acknowledgement; hooks cannot alter results (`SR-11`).
- **Status**: Implemented
- **Evidence**: `packages/events/src/ports/envelope.ts`, `packages/events/src/engine/event-engine.ts`, `packages/events/tests/engine.spec.ts`

## DEC-03 Single domain transaction with claim-first inbox and canonical locks

- **Context**: Applying a fact and recording it must commit or roll back together, and replicas must not judge the same entity concurrently (`SR-02`, `SR-04`, `BR-01`).
- **Decision**: The handler's `ctx.tx` is the transaction used by inbox claim, entity locks, positions, fulfillments and outbox; locks are taken in canonical order.
- **Consequences**: Exactly-once effect without distributed transactions; skip decisions commit the claim, handler errors roll it back.
- **Status**: Implemented
- **Evidence**: `packages/events/src/engine/envelope-pipeline.ts`, `packages/events/tests/engine.spec.ts`, `tests/integration/postgres-stores.integration.spec.ts`

## DEC-04 Pluggable consistency strategies per event definition

- **Context**: Event streams have different semantics: additive deltas, entity state and strict sequences (`BR-02`, `BR-03`, `BR-08`).
- **Decision**: `ConsistencyStrategy` implemented by `IdempotentStrategy`, `StateConvergenceStrategy` (version first, delete wins) and `OrderedSequenceStrategy`.
- **Consequences**: Each event definition picks its contract; new strategies plug in through the registry.
- **Status**: Implemented
- **Evidence**: `packages/events/src/strategies/registry.ts`, `packages/events/tests/state-strategy.spec.ts`, `packages/events/tests/ordered-strategy.spec.ts`

## DEC-05 Durable deferral queue with fulfillment keys

- **Context**: A fact whose prerequisite is unknown must wait without blocking the consumer or being lost (`BR-04`, `SR-05`).
- **Decision**: `ctx.deferUntil(key)` rolls back and parks the fact; `ctx.fulfill(key)` wakes it in the committing transaction; claims are lease-fenced and re-checked after scheduling.
- **Consequences**: No lost wake-ups, no double application after a crash.
- **Status**: Implemented
- **Evidence**: `packages/events/src/engine/deferral-coordinator.ts`, `packages/events/src/engine/deferral-drainer.ts`, `packages/events/tests/engine-deferrals.spec.ts`

## DEC-06 Deduplicated dead letters with raw-envelope replay

- **Context**: Unusable facts must stay reviewable once per consumer and fact, and recover safely (`BR-05`, `BR-06`, `SR-15`).
- **Decision**: Dead letters are unique per consumer and message with an occurrence count; replay re-dispatches the RAW envelope so upcast happens exactly once.
- **Consequences**: Replay bypasses nothing; a batch never aborts.
- **Status**: Implemented
- **Evidence**: `packages/events/src/engine/dead-letter-api.ts`, `packages/events/tests/engine-dlq-lifecycle.spec.ts`

## DEC-07 Opt-in transactional outbox with broker-agnostic relay

- **Context**: Publication must happen if and only if the business change commits (`SR-01`).
- **Decision**: `OutboxWriter` appends inside the domain transaction; `OutboxRelay` claims, calls the host's `deliverBatch` and settles with lease fencing.
- **Consequences**: Any transport can deliver; services that never publish pay nothing.
- **Status**: Implemented
- **Evidence**: `packages/events/src/outbox/relay.ts`, `packages/events/tests/outbox.spec.ts`, `tests/integration/postgres-outbox.integration.spec.ts`

## DEC-08 Hybrid edge + level trigger loop

- **Context**: Background work needs low latency and must survive missed notifications (`SR-05`, `SR-08`).
- **Decision**: `HybridTriggerLoop` runs on an edge trigger plus a jittered level sweep, with exponential backoff on failure and bounded drain on stop.
- **Consequences**: Wake-ups are an optimization; correctness never depends on them.
- **Status**: Implemented
- **Evidence**: `packages/core/src/runtime/hybrid-trigger-loop.ts`, `packages/core/tests/hybrid-trigger-loop.spec.ts`

## DEC-09 Storage ports with a shared conformance suite and transaction bridges

- **Context**: Storage must be replaceable and verifiably equivalent (`SR-12`, `SR-13`).
- **Decision**: `EventStorage` ports live in `events`; `@meridian/testing` ships the conformance cases; `@meridian/postgres` implements them and bridges Prisma, Drizzle and Kysely transactions.
- **Consequences**: A new storage passes the same cases; domain writes and Meridian tables share one transaction.
- **Status**: Implemented
- **Evidence**: `packages/testing/src/conformance/suite.ts`, `tests/integration/postgres-conformance.integration.spec.ts`, `tests/integration/postgres-bridges.integration.spec.ts`
