# Design · `UC-08` `startEngine()`

<!-- prettier-ignore -->
> | [🏠️](../../../README.md) | [03 · Design](../../README.md) | [Use Cases](../README.md) | [Specification](../../../01-requirements/03-use-case-details/startEngine/README.md) | [Analysis](../../../02-analysis/use-cases/startEngine/README.md) | **Design** | [Implementation](../../../04-implementation/use-cases/startEngine/README.md) |
> |---|---|---|---|---|---|---|

![Sequence](sequence.svg) · Source: [sequence.puml](sequence.puml)

## Participants

| Design Class                           | Analysis Class           | Module                               |
| -------------------------------------- | ------------------------ | ------------------------------------ |
| `EventEngine.start`                    | `LifecycleBoundary`      | `@meridian/events`                   |
| `createEventEngine`                    | `EngineLifecycleControl` | `@meridian/events`                   |
| `DeferralDrainer`, `HybridTriggerLoop` | `DeferEventControl`      | `@meridian/events`, `@meridian/core` |

## Contracts

| Interface / Event     | Input | Output          | Errors (`01` -> `03`)                                                                |
| --------------------- | ----- | --------------- | ------------------------------------------------------------------------------------ |
| `EventEngine.start()` | —     | `Promise<void>` | [already started] -> no-op; [engine was stopped] -> `MeridianError` `ENGINE_STOPPED` |

## Data Touched

| Table / Store | Operation                                                          |
| ------------- | ------------------------------------------------------------------ |
| —             | LISTEN subscription on the deferral channel when a notifier exists |

## Design Decisions

The engine owns its drainer loop; subscription to the wake channel precedes the loop start (`DEC-08`).
