# Analysis · `UC-09` `stopEngine()`

<!-- prettier-ignore -->
> | [🏠️](../../../README.md) | [02 · Analysis](../../README.md) | [Use Cases](../README.md) | [Specification](../../../01-requirements/03-use-case-details/stopEngine/README.md) | **Analysis** | [Design](../../../03-design/use-cases/stopEngine/README.md) | [Implementation](../../../04-implementation/use-cases/stopEngine/README.md) |
> |---|---|---|---|---|---|---|

![Collaboration](collaboration.svg) · Source: [collaboration.puml](collaboration.puml)

## Participating Classes

| Class                    | Stereotype | Responsibility                                                                                                              |
| ------------------------ | ---------- | --------------------------------------------------------------------------------------------------------------------------- |
| `LifecycleBoundary`      | `boundary` | Accepts start and stop requests from the host application and reports the resulting state.                                  |
| `EngineLifecycleControl` | `control`  | Stops resumption letting in-flight work finish, then releases the wake channel.                                             |
| `DeferEventControl`      | `control`  | Holds a fact whose prerequisite is unknown, resumes it after delay or prerequisite arrival, and enforces the attempt limit. |

## Invariants

- Resumption stops before the wake channel is released; the host process is never terminated.
- Stopping an engine that is already stopped changes nothing.
