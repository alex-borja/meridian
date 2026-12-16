# Implementation · `UC-03` `deferEvent()`

<!-- prettier-ignore -->
> | [🏠️](../../../README.md) | [04 · Implementation](../../README.md) | [Specification](../../../01-requirements/03-use-case-details/deferEvent/README.md) | [Analysis](../../../02-analysis/use-cases/deferEvent/README.md) | [Design](../../../03-design/use-cases/deferEvent/README.md) | **Implementation** |
> |---|---|---|---|---|---|

**Status**: ✅ Implemented · **Verification**: Real PostgreSQL in the integration suite.

## Code

| Element                               | Role                                                           | Location                                                                                                                  |
| ------------------------------------- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `HandlerContext.deferUntil / fulfill` | Park and wake keys                                             | [`packages/events/src/engine/engine-types.ts`](../../../../../packages/events/src/engine/engine-types.ts)                 |
| `DeferralCoordinator`                 | Schedule, post-schedule re-check, notify                       | [`packages/events/src/engine/deferral-coordinator.ts`](../../../../../packages/events/src/engine/deferral-coordinator.ts) |
| `DeferralDrainer`                     | Claim, re-dispatch, complete, reschedule, mark `DEAD`          | [`packages/events/src/engine/deferral-drainer.ts`](../../../../../packages/events/src/engine/deferral-drainer.ts)         |
| `DeferralStore`                       | Durable deferral port (`PENDING`, `PARKED`, `CLAIMED`, `DEAD`) | [`packages/events/src/ports/deferrals.ts`](../../../../../packages/events/src/ports/deferrals.ts)                         |
| `PostgresDeferralStore`               | Single-statement `SKIP LOCKED` claim                           | [`packages/postgres/src/stores.ts`](../../../../../packages/postgres/src/stores.ts)                                       |
| `PostgresListenNotifyWakeNotifier`    | Edge wake-up across replicas                                   | [`packages/postgres/src/notifier.ts`](../../../../../packages/postgres/src/notifier.ts)                                   |

## Tests

| Test                                                                                                         | Covers                | Location                                                                                                                        |
| ------------------------------------------------------------------------------------------------------------ | --------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `ctx.deferUntil rolls back the domain tx; ctx.fulfill wakes it`                                              | BR-04                 | [`packages/events/tests/engine-deferrals.spec.ts`](../../../../../packages/events/tests/engine-deferrals.spec.ts)               |
| `ordered 3,1,2 converges via drainOnce`                                                                      | BR-08                 | [`packages/events/tests/engine-deferrals.spec.ts`](../../../../../packages/events/tests/engine-deferrals.spec.ts)               |
| `lost-wakeup race: fulfillment committed before the insert is caught by the post-schedule re-check`          | SR-05                 | [`packages/events/tests/engine-deferrals.spec.ts`](../../../../../packages/events/tests/engine-deferrals.spec.ts)               |
| `sweep promotes PARKED records whose key is already fulfilled but never woken`                               | SR-05                 | [`packages/events/tests/engine-deferrals.spec.ts`](../../../../../packages/events/tests/engine-deferrals.spec.ts)               |
| `lease fencing: expired lease is reclaimed; the stale owner's complete is fenced and nothing double-applies` | SR-05                 | [`packages/events/tests/engine-deferrals.spec.ts`](../../../../../packages/events/tests/engine-deferrals.spec.ts)               |
| `fulfill joins the domain tx: rollback leaves records PARKED, commit wakes them`                             | SR-02 on real storage | [`tests/integration/postgres-stores.integration.spec.ts`](../../../../../tests/integration/postgres-stores.integration.spec.ts) |
| `org -> team -> member converge in every order (120 permutations), nothing stays parked`                     | BR-04                 | [`tests/chaos/causal.chaos.spec.ts`](../../../../../tests/chaos/causal.chaos.spec.ts)                                           |
