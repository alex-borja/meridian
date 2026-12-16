# Analysis · `UC-03` `deferEvent()`

<!-- prettier-ignore -->
> | [🏠️](../../../README.md) | [02 · Analysis](../../README.md) | [Use Cases](../README.md) | [Specification](../../../01-requirements/03-use-case-details/deferEvent/README.md) | **Analysis** | [Design](../../../03-design/use-cases/deferEvent/README.md) | [Implementation](../../../04-implementation/use-cases/deferEvent/README.md) |
> |---|---|---|---|---|---|---|

![Collaboration](collaboration.svg) · Source: [collaboration.puml](collaboration.puml)

## Participating Classes

| Class                    | Stereotype | Responsibility                                                                                                                                  |
| ------------------------ | ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `DeliveryBoundary`       | `boundary` | Receives delivered facts and answers the carrier with acknowledge, redeliver or set-aside directives.                                           |
| `DeferEventControl`      | `control`  | Holds a fact whose prerequisite entity or preceding ordered step is unknown, resumes it after delay or arrival, and enforces the attempt limit. |
| `EvaluateEventControl`   | `control`  | Judges a delivered fact under its `ConsistencyMode` and applies it when admissible.                                                             |
| `WaitingEventRepository` | `entity`   | Abstracts storage of waiting facts and discovery of those due or released.                                                                      |
| `WaitingEvent`           | `entity`   | A fact held until its prerequisite entity or preceding step is applied; carries attempt count and next attempt time.                            |
| `EntityStateRepository`  | `entity`   | Abstracts per-consumer knowledge of applied facts, latest entity state and deletion records.                                                    |
| `DomainEvent`            | `entity`   | A fact about an entity: identity, type, emission time, optional version, operation, content.                                                    |

## Invariants

- A waiting fact is never applied before its prerequisite entity or preceding ordered step is applied.
- A fact waits for a bounded number of attempts, then is set aside.
