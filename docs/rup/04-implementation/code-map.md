# Code Map

<!-- prettier-ignore -->
> | [🏠️](../README.md) | [04 · Implementation](README.md) | **Code Map** | [Gaps & Deviations](gaps-and-deviations.md) |
> |---|---|---|---|

Paths are relative to the repository root; links resolve from this page.

## Packages (npm workspaces, built core first)

| Package                   | Dir                                                                 | Role                                                                                      |
| ------------------------- | ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `@meridian/core`          | [`packages/core/src`](../../../packages/core/src)                   | Config sources and `loadConfig`, `HybridTriggerLoop`, errors, `Logger`, `TelemetrySink`   |
| `@meridian/events`        | [`packages/events/src`](../../../packages/events/src)               | Ports, `defineEvent`, strategies, `createEventEngine`, dead-letter API, in-memory storage |
| `@meridian/events/outbox` | [`packages/events/src/outbox`](../../../packages/events/src/outbox) | `createOutboxWriter`, `createOutboxRelay`, in-memory outbox store                         |
| `@meridian/postgres`      | [`packages/postgres/src`](../../../packages/postgres/src)           | Stores, transactions, migrations, wake notifier, prune, outbox store, bridges             |
| `@meridian/testing`       | [`packages/testing/src`](../../../packages/testing/src)             | `assertConverges`, `createChaosHarness`, storage conformance suite                        |

## Entrypoints and factories

| Symbol                                     | Location                                                                                                    | Purpose                                                                                            |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `createEventEngine`                        | [`packages/events/src/engine/event-engine.ts`](../../../packages/events/src/engine/event-engine.ts)         | Engine: `handle`, `process`, `processBatch`, `drainOnce`, `deadLetters`, `start`, `stop`, `health` |
| `defineEvent`                              | [`packages/events/src/definition/define-event.ts`](../../../packages/events/src/definition/define-event.ts) | Event type with schema, upcast and entity facts                                                    |
| `createInMemoryStorage`                    | [`packages/events/src/in-memory/storage.ts`](../../../packages/events/src/in-memory/storage.ts)             | Zero-infrastructure `EventStorage`                                                                 |
| `createPostgresStorage`                    | [`packages/postgres/src/storage.ts`](../../../packages/postgres/src/storage.ts)                             | Durable `EventStorage`                                                                             |
| `pgTransactions`                           | [`packages/postgres/src/transactions.ts`](../../../packages/postgres/src/transactions.ts)                   | Transaction bridge shared with domain writes                                                       |
| `ensureSchema` / `exportMigrations`        | [`packages/postgres/src/migrations.ts`](../../../packages/postgres/src/migrations.ts)                       | Idempotent sync and versioned migrations                                                           |
| `pruneOperationalTables`                   | [`packages/postgres/src/prune.ts`](../../../packages/postgres/src/prune.ts)                                 | Per-table retention                                                                                |
| `createOutboxWriter` / `createOutboxRelay` | [`packages/events/src/outbox`](../../../packages/events/src/outbox)                                         | Opt-in transactional outbox                                                                        |
| `assertConverges` / `createChaosHarness`   | [`packages/testing/src/chaos/harness.ts`](../../../packages/testing/src/chaos/harness.ts)                   | Permutation and fault-injection verification                                                       |
| `runStorageConformanceSuite`               | [`packages/testing/src/conformance/suite.ts`](../../../packages/testing/src/conformance/suite.ts)           | Shared storage conformance cases                                                                   |

## Subpath exports

| Subpath                      | Location                                                                              |
| ---------------------------- | ------------------------------------------------------------------------------------- |
| `@meridian/events/ports`     | [`packages/events/src/ports`](../../../packages/events/src/ports)                     |
| `@meridian/events/outbox`    | [`packages/events/src/outbox/index.ts`](../../../packages/events/src/outbox/index.ts) |
| `@meridian/postgres/prisma`  | [`packages/postgres/src/prisma`](../../../packages/postgres/src/prisma)               |
| `@meridian/postgres/drizzle` | [`packages/postgres/src/drizzle`](../../../packages/postgres/src/drizzle)             |
| `@meridian/postgres/kysely`  | [`packages/postgres/src/kysely`](../../../packages/postgres/src/kysely)               |

## Transport recipes (not packages)

| Recipe                   | Location                                                                                                                                                                                                           |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Webhook server           | [`examples/webhook-fastify`](../../../examples/webhook-fastify)                                                                                                                                                    |
| Queue consumers          | [`examples/rabbitmq`](../../../examples/rabbitmq), [`examples/kafkajs`](../../../examples/kafkajs), [`examples/lambda-sqs`](../../../examples/lambda-sqs), [`examples/resilientmq`](../../../examples/resilientmq) |
| Framework and ORM wiring | [`examples/nestjs-prisma`](../../../examples/nestjs-prisma), [`examples/prisma`](../../../examples/prisma)                                                                                                         |
| Shared engine and events | [`examples/shared`](../../../examples/shared)                                                                                                                                                                      |

## Mechanism locations

| Mechanism                          | Location                                                                                                  |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Result statuses                    | [`packages/events/src/ports/envelope.ts`](../../../packages/events/src/ports/envelope.ts)                 |
| Deferral states                    | [`packages/events/src/ports/deferrals.ts`](../../../packages/events/src/ports/deferrals.ts)               |
| Outbox states                      | [`packages/events/src/ports/outbox.ts`](../../../packages/events/src/ports/outbox.ts)                     |
| Dead-letter record and store       | [`packages/events/src/ports/dead-letters.ts`](../../../packages/events/src/ports/dead-letters.ts)         |
| Entity positions and ordering rule | [`packages/events/src/ports/positions.ts`](../../../packages/events/src/ports/positions.ts)               |
| Engine hooks and observer          | [`packages/events/src/engine/engine-observer.ts`](../../../packages/events/src/engine/engine-observer.ts) |

## Verification assets

| Asset                 | Location                                                                                                                                                                                                                                     |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Package tests         | [`packages/events/tests`](../../../packages/events/tests), [`packages/core/tests`](../../../packages/core/tests), [`packages/postgres/tests`](../../../packages/postgres/tests), [`packages/testing/tests`](../../../packages/testing/tests) |
| Dependency-graph test | [`tests/architecture/dependency-graph.spec.ts`](../../../tests/architecture/dependency-graph.spec.ts)                                                                                                                                        |
| Chaos suites          | [`tests/chaos`](../../../tests/chaos)                                                                                                                                                                                                        |
| Live storage suites   | [`tests/integration`](../../../tests/integration)                                                                                                                                                                                            |
