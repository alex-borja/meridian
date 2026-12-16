# Analysis · `UC-01` `publishEvent()`

<!-- prettier-ignore -->
> | [🏠️](../../../README.md) | [02 · Analysis](../../README.md) | [Use Cases](../README.md) | [Specification](../../../01-requirements/03-use-case-details/publishEvent/README.md) | **Analysis** | [Design](../../../03-design/use-cases/publishEvent/README.md) | [Implementation](../../../04-implementation/use-cases/publishEvent/README.md) |
> |---|---|---|---|---|---|---|

![Collaboration](collaboration.svg) · Source: [collaboration.puml](collaboration.puml)

## Participating Classes

| Class                 | Stereotype | Responsibility                                                                                                        |
| --------------------- | ---------- | --------------------------------------------------------------------------------------------------------------------- |
| `PublicationBoundary` | `boundary` | Receives a fact together with its business change from the producing application and reports the publication outcome. |
| `PublishEventControl` | `control`  | Validates a fact against its event type, records it with its business change, and hands it to the message carrier.    |
| `EventType`           | `entity`   | Definition of a kind of fact: expected content shape and prerequisite references.                                     |
| `DomainEvent`         | `entity`   | A fact about an entity: identity, type, emission time, optional version, operation, content.                          |
| `EventRepository`     | `entity`   | Abstracts storage of recorded facts.                                                                                  |
| `BrokerGateway`       | `boundary` | External gateway through which recorded facts are handed to the message carrier.                                      |

## Invariants

- A fact is handed over only if its business change committed.
- A fact is recorded together with its business change, or not at all.
