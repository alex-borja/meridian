# Implementation · `UC-08` `startEngine()`

<!-- prettier-ignore -->
> | [🏠️](../../../README.md) | [04 · Implementation](../../README.md) | [Specification](../../../01-requirements/03-use-case-details/startEngine/README.md) | [Analysis](../../../02-analysis/use-cases/startEngine/README.md) | [Design](../../../03-design/use-cases/startEngine/README.md) | **Implementation** |
> |---|---|---|---|---|---|

**Status**: ✅ Implemented · **Verification**: In-memory engine in package tests; wake-up on real storage in the integration suite.

## Code

| Element             | Role                                                       | Location                                                                                                              |
| ------------------- | ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `EventEngine.start` | Subscribes to the wake channel and starts the drainer loop | [`packages/events/src/engine/event-engine.ts`](../../../../../packages/events/src/engine/event-engine.ts)             |
| `HybridTriggerLoop` | Edge trigger plus jittered level sweep                     | [`packages/core/src/runtime/hybrid-trigger-loop.ts`](../../../../../packages/core/src/runtime/hybrid-trigger-loop.ts) |
| `WakeNotifier`      | Wake channel port                                          | [`packages/events/src/ports/wake-notifier.ts`](../../../../../packages/events/src/ports/wake-notifier.ts)             |

## Tests

| Test                                                                             | Covers                          | Location                                                                                                                            |
| -------------------------------------------------------------------------------- | ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `started engine is woken by the notifier (edge trigger)`                         | Start activates wake-ups, SR-05 | [`packages/events/tests/engine-deferrals.spec.ts`](../../../../../packages/events/tests/engine-deferrals.spec.ts)                   |
| `started engine is woken by LISTEN/NOTIFY across instances (post-commit notify)` | SR-05 on real storage           | [`tests/integration/postgres-notifier.integration.spec.ts`](../../../../../tests/integration/postgres-notifier.integration.spec.ts) |
| `stop() is idempotent, closes the notifier and forbids restart`                  | Refused restart                 | [`packages/events/tests/engine-dlq-lifecycle.spec.ts`](../../../../../packages/events/tests/engine-dlq-lifecycle.spec.ts)           |
