# Design · `UC-09` `stopEngine()`

<!-- prettier-ignore -->
> | [🏠️](../../../README.md) | [03 · Design](../../README.md) | [Use Cases](../README.md) | [Specification](../../../01-requirements/03-use-case-details/stopEngine/README.md) | [Analysis](../../../02-analysis/use-cases/stopEngine/README.md) | **Design** | [Implementation](../../../04-implementation/use-cases/stopEngine/README.md) |
> |---|---|---|---|---|---|---|

![Sequence](sequence.svg) · Source: [sequence.puml](sequence.puml)

## Participants

| Design Class                           | Analysis Class           | Module                               |
| -------------------------------------- | ------------------------ | ------------------------------------ |
| `EventEngine.stop`                     | `LifecycleBoundary`      | `@meridian/events`                   |
| `createEventEngine`                    | `EngineLifecycleControl` | `@meridian/events`                   |
| `DeferralDrainer`, `HybridTriggerLoop` | `DeferEventControl`      | `@meridian/events`, `@meridian/core` |

## Contracts

| Interface / Event                     | Input                  | Output          | Errors (`01` -> `03`)                                                                                                          |
| ------------------------------------- | ---------------------- | --------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `EventEngine.stop({drainTimeoutMs?})` | Optional drain timeout | `Promise<void>` | [already stopped or stopping] -> same settled outcome; [drain timeout exceeded] -> unfinished leases expire and are re-claimed |

## Data Touched

| Table / Store | Operation                                                      |
| ------------- | -------------------------------------------------------------- |
| `deferrals`   | unfinished `CLAIMED` records recover after their lease expires |

## Design Decisions

Stop drains the loop, unsubscribes and closes the notifier, then marks the engine stopped; it can never restart (`DEC-08`).
