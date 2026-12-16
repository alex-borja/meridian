# Implementation · `UC-09` `stopEngine()`

<!-- prettier-ignore -->
> | [🏠️](../../../README.md) | [04 · Implementation](../../README.md) | [Specification](../../../01-requirements/03-use-case-details/stopEngine/README.md) | [Analysis](../../../02-analysis/use-cases/stopEngine/README.md) | [Design](../../../03-design/use-cases/stopEngine/README.md) | **Implementation** |
> |---|---|---|---|---|---|

**Status**: ✅ Implemented · **Verification**: In-memory engine in package tests.

## Code

| Element                  | Role                                                               | Location                                                                                                              |
| ------------------------ | ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------- |
| `EventEngine.stop`       | Drains the loop, unsubscribes, closes the notifier, never restarts | [`packages/events/src/engine/event-engine.ts`](../../../../../packages/events/src/engine/event-engine.ts)             |
| `HybridTriggerLoop.stop` | Bounded drain of in-flight work                                    | [`packages/core/src/runtime/hybrid-trigger-loop.ts`](../../../../../packages/core/src/runtime/hybrid-trigger-loop.ts) |

## Tests

| Test                                                            | Covers               | Location                                                                                                                  |
| --------------------------------------------------------------- | -------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `stop() is idempotent, closes the notifier and forbids restart` | SR-09                | [`packages/events/tests/engine-dlq-lifecycle.spec.ts`](../../../../../packages/events/tests/engine-dlq-lifecycle.spec.ts) |
| `stop({drainTimeoutMs}) gives up on a hung run`                 | Drain on stop, SR-09 | [`packages/core/tests/hybrid-trigger-loop.spec.ts`](../../../../../packages/core/tests/hybrid-trigger-loop.spec.ts)       |
