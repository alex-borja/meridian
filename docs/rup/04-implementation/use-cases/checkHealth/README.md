# Implementation · `UC-07` `checkHealth()`

<!-- prettier-ignore -->
> | [🏠️](../../../README.md) | [04 · Implementation](../../README.md) | [Specification](../../../01-requirements/03-use-case-details/checkHealth/README.md) | [Analysis](../../../02-analysis/use-cases/checkHealth/README.md) | [Design](../../../03-design/use-cases/checkHealth/README.md) | **Implementation** |
> |---|---|---|---|---|---|

**Status**: ✅ Implemented · **Verification**: In-memory engine in package tests.

## Code

| Element                   | Role                                                | Location                                                                                                              |
| ------------------------- | --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `EventEngine.health`      | Status from engine state and drainer loop state     | [`packages/events/src/engine/event-engine.ts`](../../../../../packages/events/src/engine/event-engine.ts)             |
| `EngineHealth`            | Result shape                                        | [`packages/events/src/engine/engine-types.ts`](../../../../../packages/events/src/engine/engine-types.ts)             |
| `HybridTriggerLoop.state` | `stopped`, `idle`, `running`, `backoff`, `stopping` | [`packages/core/src/runtime/hybrid-trigger-loop.ts`](../../../../../packages/core/src/runtime/hybrid-trigger-loop.ts) |

## Tests

| Test                                                            | Covers                            | Location                                                                                                                  |
| --------------------------------------------------------------- | --------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `stop() is idempotent, closes the notifier and forbids restart` | Health `stopped` then `ok`, SR-08 | [`packages/events/tests/engine-dlq-lifecycle.spec.ts`](../../../../../packages/events/tests/engine-dlq-lifecycle.spec.ts) |
