# Implementation · `UC-06` `replayQuarantinedEvent()`

<!-- prettier-ignore -->
> | [🏠️](../../../README.md) | [04 · Implementation](../../README.md) | [Specification](../../../01-requirements/03-use-case-details/replayQuarantinedEvent/README.md) | [Analysis](../../../02-analysis/use-cases/replayQuarantinedEvent/README.md) | [Design](../../../03-design/use-cases/replayQuarantinedEvent/README.md) | **Implementation** |
> |---|---|---|---|---|---|

**Status**: ✅ Implemented · **Verification**: Real PostgreSQL in the integration suite.

## Code

| Element                  | Role                                    | Location                                                                                                              |
| ------------------------ | --------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `createDeadLetterApi`    | `replay`, `replayBatch`, `delete`       | [`packages/events/src/engine/dead-letter-api.ts`](../../../../../packages/events/src/engine/dead-letter-api.ts)       |
| `InboundDispatcher`      | Re-dispatch with `source: replay`       | [`packages/events/src/engine/inbound-dispatcher.ts`](../../../../../packages/events/src/engine/inbound-dispatcher.ts) |
| `DeferralStore.schedule` | `reviveDead` re-parks a `DEAD` deferral | [`packages/events/src/ports/deferrals.ts`](../../../../../packages/events/src/ports/deferrals.ts)                     |

## Tests

| Test                                                                                     | Covers                | Location                                                                                                                        |
| ---------------------------------------------------------------------------------------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `replay upcasts exactly once, applies, and marks replayed`                               | BR-06, BR-01          | [`packages/events/tests/engine-dlq-lifecycle.spec.ts`](../../../../../packages/events/tests/engine-dlq-lifecycle.spec.ts)       |
| `replayBatch isolates per-item failures and never aborts`                                | BR-06                 | [`packages/events/tests/engine-dlq-lifecycle.spec.ts`](../../../../../packages/events/tests/engine-dlq-lifecycle.spec.ts)       |
| `DLQ replay that re-defers revives the DEAD deferral and later drains to applied`        | BR-04, BR-06          | [`packages/events/tests/engine-deferrals.spec.ts`](../../../../../packages/events/tests/engine-deferrals.spec.ts)               |
| `replayBatch also revives; live schedule without reviveDead never touches a DEAD record` | BR-06                 | [`packages/events/tests/engine-deferrals.spec.ts`](../../../../../packages/events/tests/engine-deferrals.spec.ts)               |
| `schedule is idempotent; reviveDead resets only DEAD records`                            | BR-06 on real storage | [`tests/integration/postgres-stores.integration.spec.ts`](../../../../../tests/integration/postgres-stores.integration.spec.ts) |
