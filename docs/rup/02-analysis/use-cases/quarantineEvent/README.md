# Analysis · `UC-04` `quarantineEvent()`

<!-- prettier-ignore -->
> | [🏠️](../../../README.md) | [02 · Analysis](../../README.md) | [Use Cases](../README.md) | [Specification](../../../01-requirements/03-use-case-details/quarantineEvent/README.md) | **Analysis** | [Design](../../../03-design/use-cases/quarantineEvent/README.md) | [Implementation](../../../04-implementation/use-cases/quarantineEvent/README.md) |
> |---|---|---|---|---|---|---|

![Collaboration](collaboration.svg) · Source: [collaboration.puml](collaboration.puml)

## Participating Classes

| Class                    | Stereotype | Responsibility                                                                                                              |
| ------------------------ | ---------- | --------------------------------------------------------------------------------------------------------------------------- |
| `DeliveryBoundary`       | `boundary` | Receives delivered facts and answers the carrier with acknowledge, redeliver or set-aside directives.                       |
| `QuarantineEventControl` | `control`  | Sets unusable facts aside once per consumer and fact identity with a reason, and presents set-aside facts a page at a time. |
| `QuarantineRepository`   | `entity`   | Abstracts storage and paged lookup of quarantined facts.                                                                    |
| `QuarantinedEvent`       | `entity`   | A fact set aside with reason, occurrence count, consumer, and replayed indication.                                          |
| `WaitingEventRepository` | `entity`   | Abstracts storage of waiting facts and discovery of those due or released.                                                  |
| `DomainEvent`            | `entity`   | A fact about an entity: identity, type, emission time, optional version, operation, content.                                |

## Invariants

- A quarantined fact is recorded once per consumer and fact identity and always carries a reason.
- A quarantined fact is not applied until replayed.
