# Analysis · `UC-05` `listQuarantinedEvents()`

<!-- prettier-ignore -->
> | [🏠️](../../../README.md) | [02 · Analysis](../../README.md) | [Use Cases](../README.md) | [Specification](../../../01-requirements/03-use-case-details/listQuarantinedEvents/README.md) | **Analysis** | [Design](../../../03-design/use-cases/listQuarantinedEvents/README.md) | [Implementation](../../../04-implementation/use-cases/listQuarantinedEvents/README.md) |
> |---|---|---|---|---|---|---|

![Collaboration](collaboration.svg) · Source: [collaboration.puml](collaboration.puml)

## Participating Classes

| Class                    | Stereotype | Responsibility                                                                              |
| ------------------------ | ---------- | ------------------------------------------------------------------------------------------- |
| `OperatorConsole`        | `boundary` | Operator-facing boundary to list and replay quarantined facts.                              |
| `QuarantineEventControl` | `control`  | Sets unusable facts aside with a reason, and presents the set-aside facts a page at a time. |
| `QuarantineRepository`   | `entity`   | Abstracts storage and paged lookup of quarantined facts.                                    |
| `QuarantinedEvent`       | `entity`   | A fact set aside with reason, occurrence count, consumer, and replayed indication.          |

## Invariants

- Listing never changes a quarantined fact.
- The result never exceeds the requested page size and lists oldest first.
