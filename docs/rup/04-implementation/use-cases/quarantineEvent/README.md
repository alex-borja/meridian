# Implementation · `UC-04` `quarantineEvent()`

<!-- prettier-ignore -->
> | [🏠️](../../../README.md) | [04 · Implementation](../../README.md) | [Specification](../../../01-requirements/03-use-case-details/quarantineEvent/README.md) | [Analysis](../../../02-analysis/use-cases/quarantineEvent/README.md) | [Design](../../../03-design/use-cases/quarantineEvent/README.md) | **Implementation** |
> |---|---|---|---|---|---|

**Status**: ✅ Implemented · **Verification**: Real PostgreSQL in the integration suite.

## Code

| Element                   | Role                                                                         | Location                                                                                                                  |
| ------------------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `DeadLetterWriter`        | Upsert with occurrence count; `duplicate` when a concurrent delivery settled | [`packages/events/src/engine/dead-letter-writer.ts`](../../../../../packages/events/src/engine/dead-letter-writer.ts)     |
| `DeadLetterStore`         | Deduplicated dead-letter port                                                | [`packages/events/src/ports/dead-letters.ts`](../../../../../packages/events/src/ports/dead-letters.ts)                   |
| `PostgresDeadLetterStore` | Unique per consumer and message                                              | [`packages/postgres/src/stores.ts`](../../../../../packages/postgres/src/stores.ts)                                       |
| `InMemoryDeadLetterStore` | Contract-identical memory store                                              | [`packages/events/src/in-memory/dead-letter-store.ts`](../../../../../packages/events/src/in-memory/dead-letter-store.ts) |
| `unknownEventPolicy`      | `dead_letter`, `retryable_error` or `ignore`                                 | [`packages/events/src/engine/engine-types.ts`](../../../../../packages/events/src/engine/engine-types.ts)                 |

## Tests

| Test                                                                                     | Covers                | Location                                                                                                                        |
| ---------------------------------------------------------------------------------------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `invalid payload is dead-lettered with the RAW envelope`                                 | BR-05                 | [`packages/events/tests/engine.spec.ts`](../../../../../packages/events/tests/engine.spec.ts)                                   |
| `retryable failure dead-letters once the attempt budget is exhausted`                    | SR-06                 | [`packages/events/tests/engine.spec.ts`](../../../../../packages/events/tests/engine.spec.ts)                                   |
| `retryable failures back off; exhausted attempts dead-letter and mark the deferral DEAD` | BR-04                 | [`packages/events/tests/engine-deferrals.spec.ts`](../../../../../packages/events/tests/engine-deferrals.spec.ts)               |
| `schemaVersion newer than the definition is retryable, not poison`                       | BR-05                 | [`packages/events/tests/engine-dlq-lifecycle.spec.ts`](../../../../../packages/events/tests/engine-dlq-lifecycle.spec.ts)       |
| `dead letters dedupe per (consumer, message) with occurrences; list/markReplayed/delete` | BR-06 on real storage | [`tests/integration/postgres-stores.integration.spec.ts`](../../../../../tests/integration/postgres-stores.integration.spec.ts) |
