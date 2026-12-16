# Analysis · `UC-08` `startEngine()`

<!-- prettier-ignore -->
> | [🏠️](../../../README.md) | [02 · Analysis](../../README.md) | [Use Cases](../README.md) | [Specification](../../../01-requirements/03-use-case-details/startEngine/README.md) | **Analysis** | [Design](../../../03-design/use-cases/startEngine/README.md) | [Implementation](../../../04-implementation/use-cases/startEngine/README.md) |
> |---|---|---|---|---|---|---|

![Collaboration](collaboration.svg) · Source: [collaboration.puml](collaboration.puml)

## Participating Classes

| Class                    | Stereotype | Responsibility                                                                                                                                  |
| ------------------------ | ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `LifecycleBoundary`      | `boundary` | Accepts start and stop requests from the host application and reports the resulting state.                                                      |
| `EngineLifecycleControl` | `control`  | Activates resumption of held facts and wake-up listening; refuses a restart after stop.                                                         |
| `DeferEventControl`      | `control`  | Holds a fact whose prerequisite entity or preceding ordered step is unknown, resumes it after delay or arrival, and enforces the attempt limit. |

## Invariants

- Starting an engine that is already running changes nothing.
- An engine that was stopped is never started again.
