# Implementation · `UC-05` `listQuarantinedEvents()`

<!-- prettier-ignore -->
> | [🏠️](../../../README.md) | [04 · Implementation](../../README.md) | [Specification](../../../01-requirements/03-use-case-details/listQuarantinedEvents/README.md) | [Analysis](../../../02-analysis/use-cases/listQuarantinedEvents/README.md) | [Design](../../../03-design/use-cases/listQuarantinedEvents/README.md) | **Implementation** |
> |---|---|---|---|---|---|

**Status**: ✅ Implemented · **Verification**: Real PostgreSQL in the integration suite.

## Code

| Element                   | Role                                 | Location                                                                                                        |
| ------------------------- | ------------------------------------ | --------------------------------------------------------------------------------------------------------------- |
| `createDeadLetterApi`     | `list`, `get` scoped to the consumer | [`packages/events/src/engine/dead-letter-api.ts`](../../../../../packages/events/src/engine/dead-letter-api.ts) |
| `DeadLetterStore.list`    | Cursor-paged by `(firstSeenAt, id)`  | [`packages/events/src/ports/dead-letters.ts`](../../../../../packages/events/src/ports/dead-letters.ts)         |
| `PostgresDeadLetterStore` | Durable listing                      | [`packages/postgres/src/stores.ts`](../../../../../packages/postgres/src/stores.ts)                             |

## Tests

| Test                                                                                     | Covers | Location                                                                                                                        |
| ---------------------------------------------------------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------- |
| `dead letters dedupe per (consumer, message) with occurrences; list/markReplayed/delete` | BR-06  | [`tests/integration/postgres-stores.integration.spec.ts`](../../../../../tests/integration/postgres-stores.integration.spec.ts) |
| `replay upcasts exactly once, applies, and marks replayed`                               | BR-06  | [`packages/events/tests/engine-dlq-lifecycle.spec.ts`](../../../../../packages/events/tests/engine-dlq-lifecycle.spec.ts)       |
