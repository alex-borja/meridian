# Analysis · `UC-07` `checkHealth()`

<!-- prettier-ignore -->
> | [🏠️](../../../README.md) | [02 · Analysis](../../README.md) | [Use Cases](../README.md) | [Specification](../../../01-requirements/03-use-case-details/checkHealth/README.md) | **Analysis** | [Design](../../../03-design/use-cases/checkHealth/README.md) | [Implementation](../../../04-implementation/use-cases/checkHealth/README.md) |
> |---|---|---|---|---|---|---|

![Collaboration](collaboration.svg) · Source: [collaboration.puml](collaboration.puml)

## Participating Classes

| Class                | Stereotype | Responsibility                                                                              |
| -------------------- | ---------- | ------------------------------------------------------------------------------------------- |
| `HealthBoundary`     | `boundary` | Presents the engine status, resumption activity and latest failure to the platform monitor. |
| `CheckHealthControl` | `control`  | Derives ok, degraded or stopped from the engine state and the resumption activity.          |

## Invariants

- Status is stopped unless the engine is running; degraded while resumption is failing and backing off; otherwise ok.
- Answering never changes the engine.
