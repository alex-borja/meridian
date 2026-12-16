# Changelog

All notable changes to this project are documented in this file.
The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased] — 0.3.0

Breaking redirect: Meridian is now a transport-agnostic toolkit for consumer-side out-of-order event convergence. Clean rewrite; the removals below are the cut list.

### Removed

- `@meridian/jobs` (replaced by an internal deferral store in `@meridian/events`), `@meridian/runtime` (merged into `@meridian/events` as the event engine), `@meridian/ports` (inlined as `@meridian/events/ports`), `@meridian/tck`.
- `@meridian/broker-rabbitmq`, `@meridian/broker-kafka`, `@meridian/broker-sqs` (use native SDKs; recipes live in `examples/`).
- `@meridian/nest` and framework wrappers (DI recipe in `examples/`).
- `@meridian/orm-prisma` (replaced by `@meridian/postgres/prisma`, `/drizzle`, `/kysely` subpaths).
- `@meridian/core/zod` and `@meridian/core/runtime` subpaths; core no longer has a `zod` peer.
- `docs/guide/` operator guide (described the removed packages); see the package READMEs and `examples/`.

### Added

- Four packages: `@meridian/core`, `@meridian/events` (`./ports`, `./outbox`), `@meridian/postgres` (`./prisma`, `./drizzle`, `./kysely`), `@meridian/testing`.
- Architecture guard test (`npm run test:arch`) enforcing the package DAG, optional-peer isolation, and banned tokens.
- `@meridian/testing`: `assertConverges()` / `createChaosHarness()` (exhaustive + seeded permutations, duplicate and crash-before-commit injection, drain to quiescence, readable `ConvergenceError`) and `runStorageConformanceSuite()` storage TCK (InMemory + Postgres parity).
- `examples/`: transport recipes; `tests/integration/webhook-fastify.e2e.integration.spec.ts` runs the Fastify recipe against live Postgres.

### Changed

- `@meridian/events`: an envelope without a `messageId` now returns `status: "rejected"` (`NonRetryableError`, code `INVALID_ENVELOPE`) instead of `retryable_error`, and is reported to hooks/telemetry. Transports ack + alert (HTTP 400) instead of redelivering forever.
- Integration tests fail (instead of skipping) when Postgres is unreachable and `CI=true` or `MERIDIAN_REQUIRE_POSTGRES=1`; CI runs them against a Postgres 16 service.
- All packages bumped to 0.3.0; CI and the test stack now use PostgreSQL only.

### Fixed

- `@meridian/postgres`: envelopes whose payload contains U+0000 no longer fail to persist in deferrals, dead letters or the outbox (`jsonb` limitation).

## [0.2.0] - 2026-12-15

First tagged release of the `@meridian/*` toolkit (never published to npm). Earlier internal versions (0.1.x) were never published.

### Features

- `@meridian/core`: configuration loading and validation, shared primitives; Zod helpers (`z`, `booleanFlag`, `positiveInt`, `loadConfig`, `createRuntimeConfigValidator`, ...) live in the optional `@meridian/core/zod` subpath, so the root never imports `zod`.
- `@meridian/ports`: storage, ORM transaction provider, broker, wake notifier, and job store contracts.
- `@meridian/events`: transactional outbox, idempotent inbox, and a race-free out-of-order event consumer (`InboxStore.tryClaim`, `pg_advisory_xact_lock`, `EntityWatermarkStore`, monotonic `TombstoneStore`, rollback-safe deferral with an instant `wakeWaitingFor` nudge). `ctx.publish` inside a handler defaults to the handler transaction, so published events commit atomically with the handler's writes.
- `@meridian/jobs`: durable job queue with leases, retries, `PARKED` status, `JobStore.release`, `JobStore.countByType`, `JobStore.recoverExpiredLeases`, and priority-ordered claiming (lower number runs first).
- `@meridian/runtime`: `createRuntime()` / `createInMemoryRuntime()` composition root.
- `@meridian/storage-postgres` (with `LISTEN/NOTIFY` wake), `@meridian/orm-prisma`, `@meridian/broker-rabbitmq` (retry-queue strategy, publisher `routingKey`), `@meridian/broker-kafka`, `@meridian/broker-sqs` (`onDeadLetter` hook), and `@meridian/nest` (`MeridianModule`).
- `@meridian/tck`: Adapter Conformance Test Kit (`runStorageAdapterTck`, `runTransactionProviderTck`, `runBrokerAdapterTck`, `runWakeNotifierTck`) for third-party adapters.
- Standard Schema v1 support (Zod 3 and 4, Valibot, ArkType) with no runtime Zod dependency in the core packages.
- Dual ESM and CJS builds with explicit `exports` maps and npm provenance on release.

### Hardening

- Lease fencing: a worker whose lease expired can no longer overwrite results, because `saveResults` is fenced on the affected row count.
- Job ids are strings end to end.
- A delete wins over an upsert when both carry the same millisecond timestamp.
- `createRuntime()` throws when `orm` differs from `storage.transactions`, instead of silently running with two transaction providers.

### Changed

- `@meridian/tck` is now ESM-only (`require('@meridian/tck')` previously failed because it pulled in the ESM-only `vitest`). Use `import`.
- Single dead-letter plane: the store (job/inbox/outbox DLQ tables) is the default dead-letter destination.
- The `zod` peer dependency is now `>=3.24` (Standard Schema support) and was removed from `@meridian/events`, which does not import it.
- Node.js 20 is now part of the CI matrix (build, typecheck, unit tests); the chaos demo runs on Node 22+ only because it executes TypeScript natively.
- The release workflow now runs unit and integration suites and verifies that the git tag equals every publishable package version before publishing.

### Fixed

- Per-claim lease tokens (ABA fencing): a stale worker can no longer complete or release a row that was re-claimed by another worker.
- `recoverExpiredLeases` now counts the expired attempt toward the job's attempt limit.
- Job claiming honors priority across job types instead of only within one type.
- Prisma and `pg` transaction providers nest correctly using savepoints.
- Brokers never lose a message by default: Kafka throws when no dead-letter topic is configured, RabbitMQ uses a confirm channel and a default `<queue>.dlq`, and the SQS subscriber extends visibility with a heartbeat while a handler runs.
- Ordered events that carry no entity are dead-lettered instead of being deferred forever.
- The outbox relay renews its lease while publishing, so slow batches are not re-claimed by another relay.

### Added

- Community files: Code of Conduct, issue and pull request templates, Dependabot configuration.

### Remediation round 3

- Upcast-safe replay: events are stored raw (as received) so replays and dead-letter replays re-run the upcaster instead of reusing an already-upcast shape.
- Dead-letter writes now happen inside the unit of work, so a quarantine is committed or rolled back together with the surrounding inbox state.
- Tombstone and watermark tie-break fixes: equal-timestamp and equal-sequence ordering is now deterministic for deletes versus upserts.
- Concurrent dispatcher tests in the TCK (`runDispatcherConcurrencyTck`) and outbox per-partition-key FIFO cases.
- SQS: `subscribe()` reads the queue's `VisibilityTimeout` and `RedrivePolicy` via `GetQueueAttributes` (30 s fallback), so `SQSCommandFactory` now requires `GetQueueAttributesCommand`. It throws unless the queue has a RedrivePolicy or `onDeadLetter` is given (opt out with `discardOnDeadLetter`). Receive-count limit: `maxReceiveCount`, then `maxRedeliveries`, then the RedrivePolicy value, then 10. Binary bodies are sent base64 with the `meridian-encoding` attribute.
- Kafka: `subscribe()` throws unless a dead-letter publisher and topic or `onDeadLetter` is configured (opt out with `discardOnDeadLetter`); new `sessionTimeoutMs` with heartbeats sliced during retry sleeps.
- RabbitMQ: `onDeadLetter` now fires only after the DLQ republish is confirmed (and the delivery settled), never on a failed republish.
- Events: custom wire codecs may return `Uint8Array` (`encodeWireBody`, `decodeWireBody`, `BODY_ENCODING_HEADER`); the outbox relay gains per-partition-key FIFO (`orderingByPartitionKey`, default `true`); pre-handler dead letters use the inbox key `<messageId>#dead-lettered`.
- PostgreSQL: isolation levels go through a whitelist; `timeoutMs` is a real transaction deadline that rejects with `PgTransactionTimeoutError`; new `idx_<outbox>_partition_key` expression index (applied by the idempotent DDL).
- Kafka: heartbeats continue during retry sleeps so long retry delays do not trigger a consumer-group rebalance.
- Binary payload support end to end (outbox, brokers and codecs carry `Uint8Array` bodies without text coercion).
- PostgreSQL transactions: isolation levels are mapped through a fixed whitelist, and `timeoutMs` is a real transaction deadline (rollback and connection discard on expiry).
- Outbox relay: per-partition-key FIFO (`orderingByPartitionKey`, default on), so a key in retry backoff never lets later rows overtake it.
- Packaging: adapters declare their driver (`pg`, `amqplib`, `kafkajs`, `@aws-sdk/client-sqs`, `@prisma/client`) as a required peer dependency, `@meridian/nest` declares `rxjs`, every package ships `LICENSE` and declares `sideEffects` (`false`, except `@meridian/nest`, which imports `reflect-metadata`). The `@meridian/orm-prisma` peer is `@prisma/client >=7`; the unused `@prisma/adapter-pg` peer was removed.
- Operator guide under `docs/guide/` (schema and migrations, operations, NestJS, brokers).
