# Analysis · `UC-02` `deliverEvent()`

<!-- prettier-ignore -->
> | [🏠️](../../../README.md) | [02 · Analysis](../../README.md) | [Use Cases](../README.md) | [Specification](../../../01-requirements/03-use-case-details/deliverEvent/README.md) | **Analysis** | [Design](../../../03-design/use-cases/deliverEvent/README.md) | [Implementation](../../../04-implementation/use-cases/deliverEvent/README.md) |
> |---|---|---|---|---|---|---|

![Collaboration](collaboration.svg) · Source: [collaboration.puml](collaboration.puml)

## Participating Classes

| Class                    | Stereotype | Responsibility                                                                                                                                                                             |
| ------------------------ | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `DeliveryBoundary`       | `boundary` | Receives delivered facts and answers the carrier with acknowledge, redeliver or set-aside directives.                                                                                      |
| `EvaluateEventControl`   | `control`  | Judges a delivered fact under its `ConsistencyMode` (duplicate, older, superseded by deletion, unknown type, invalid, prerequisite or predecessor missing) and applies it when admissible. |
| `EventType`              | `entity`   | Definition of a kind of fact: expected content shape, consistency mode, and prerequisite references.                                                                                       |
| `ConsistencyMode`        | `entity`   | Idempotent, Latest-Wins, or Ordered processing policy governing fact evaluation.                                                                                                           |
| `DomainEvent`            | `entity`   | A fact about an entity: identity, type, emission time, optional version, operation, content.                                                                                               |
| `EntityStateRepository`  | `entity`   | Abstracts per-consumer knowledge of applied facts, latest entity state and deletion records.                                                                                               |
| `EntityState`            | `entity`   | Latest applied fact per entity (and aspect): emission time, version, operation.                                                                                                            |
| `DeletionRecord`         | `entity`   | Records that an entity was deleted, with deletion time and version.                                                                                                                        |
| `ConsumerHandlerGateway` | `boundary` | External gateway to the consumer application's handler that applies a fact to its own data.                                                                                                |

## Invariants

- Each fact has at most one effect on a consumer, however often it is delivered.
- A fact older than the latest applied fact or at/before a deletion is never applied.
- A fact is applied and recorded as applied together, or neither happens.
