# Analysis · `UC-06` `replayQuarantinedEvent()`

<!-- prettier-ignore -->
> | [🏠️](../../../README.md) | [02 · Analysis](../../README.md) | [Use Cases](../README.md) | [Specification](../../../01-requirements/03-use-case-details/replayQuarantinedEvent/README.md) | **Analysis** | [Design](../../../03-design/use-cases/replayQuarantinedEvent/README.md) | [Implementation](../../../04-implementation/use-cases/replayQuarantinedEvent/README.md) |
> |---|---|---|---|---|---|---|

![Collaboration](collaboration.svg) · Source: [collaboration.puml](collaboration.puml)

## Participating Classes

| Class                  | Stereotype | Responsibility                                                                                                                                  |
| ---------------------- | ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `OperatorConsole`      | `boundary` | Operator-facing boundary to list and replay quarantined facts.                                                                                  |
| `ReplayEventControl`   | `control`  | Re-evaluates one or a batch of quarantined facts under the same rules and marks them replayed unless quarantined again.                         |
| `QuarantineRepository` | `entity`   | Abstracts storage and paged lookup of quarantined facts.                                                                                        |
| `QuarantinedEvent`     | `entity`   | A fact set aside with reason, occurrence count, consumer, and replayed indication.                                                              |
| `EvaluateEventControl` | `control`  | Judges a delivered fact (duplicate, older, superseded by deletion, unknown type, invalid, prerequisite missing) and applies it when admissible. |

## Invariants

- A replayed fact is judged under the same rules as any delivery.
- A batch never aborts: each fact reports its own outcome.
- A fact quarantined again is not marked replayed.
