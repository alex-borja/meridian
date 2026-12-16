# Design · `UC-04` `quarantineEvent()`

<!-- prettier-ignore -->
> | [🏠️](../../../README.md) | [03 · Design](../../README.md) | [Use Cases](../README.md) | [Specification](../../../01-requirements/03-use-case-details/quarantineEvent/README.md) | [Analysis](../../../02-analysis/use-cases/quarantineEvent/README.md) | **Design** | [Implementation](../../../04-implementation/use-cases/quarantineEvent/README.md) |
> |---|---|---|---|---|---|---|

![Sequence](sequence.svg) · Source: [sequence.puml](sequence.puml)

## Participants

| Design Class                                  | Analysis Class           | Module                                   |
| --------------------------------------------- | ------------------------ | ---------------------------------------- |
| `DeadLetterWriter`                            | `QuarantineEventControl` | `@meridian/events`                       |
| `DeadLetterStore` / `PostgresDeadLetterStore` | `QuarantineRepository`   | `@meridian/events`, `@meridian/postgres` |
| `DeadLetterRecord`                            | `QuarantinedEvent`       | `@meridian/events`                       |
| `DeferralStore.dead`                          | `WaitingEventRepository` | `@meridian/events`                       |
| `EventEngine.process`                         | `DeliveryBoundary`       | `@meridian/events`                       |
| `EventEnvelope`                               | `DomainEvent`            | `@meridian/events`                       |

## Contracts

| Interface / Event                                 | Input                                   | Output                                                        | Errors (`01` -> `03`)                                                                                                                                                                                                                                                                                                   |
| ------------------------------------------------- | --------------------------------------- | ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DeadLetterWriter.write(envelope, reason, error)` | RAW `EventEnvelope`, reason text, error | `DeadLetterRecord` with `occurrences`; result `dead_lettered` | [invalid content] -> `dead_lettered`; [`NonRetryableError`] -> `dead_lettered`; [unknown type, policy `dead_letter`] -> `dead_lettered` (`UNKNOWN_EVENT_TYPE`); [attempts exhausted] -> `dead_lettered` (`attempts exhausted`); [already committed concurrently] -> `duplicate`; [storage failure] -> `retryable_error` |

## Data Touched

| Table / Store  | Operation                                                                               |
| -------------- | --------------------------------------------------------------------------------------- |
| `dead_letters` | upsert on `(consumer_id, message_id)` incrementing `occurrences`; `replayed_at` cleared |
| `deferrals`    | state `DEAD` when the waiting limit is reached                                          |

## Design Decisions

Deduplicated dead-letter queue storing the RAW envelope so replay upcasts exactly once (`DEC-06`).
