# Design · `UC-05` `listQuarantinedEvents()`

<!-- prettier-ignore -->
> | [🏠️](../../../README.md) | [03 · Design](../../README.md) | [Use Cases](../README.md) | [Specification](../../../01-requirements/03-use-case-details/listQuarantinedEvents/README.md) | [Analysis](../../../02-analysis/use-cases/listQuarantinedEvents/README.md) | **Design** | [Implementation](../../../04-implementation/use-cases/listQuarantinedEvents/README.md) |
> |---|---|---|---|---|---|---|

![Sequence](sequence.svg) · Source: [sequence.puml](sequence.puml)

## Participants

| Design Class                                  | Analysis Class           | Module                                   |
| --------------------------------------------- | ------------------------ | ---------------------------------------- |
| `DeadLetterApi` (`engine.deadLetters`)        | `OperatorConsole`        | `@meridian/events`                       |
| `DeadLetterApi.list`                          | `QuarantineEventControl` | `@meridian/events`                       |
| `DeadLetterStore` / `PostgresDeadLetterStore` | `QuarantineRepository`   | `@meridian/events`, `@meridian/postgres` |
| `DeadLetterRecord`                            | `QuarantinedEvent`       | `@meridian/events`                       |

## Contracts

| Interface / Event                       | Input                                 | Output                                                                | Errors (`01` -> `03`)                    |
| --------------------------------------- | ------------------------------------- | --------------------------------------------------------------------- | ---------------------------------------- |
| `DeadLetterApi.list({limit?, cursor?})` | Page size (default 50), opaque cursor | `DeadLetterPage` `{items, nextCursor}` ordered by `(firstSeenAt, id)` | [no record] -> empty `items`             |
| `DeadLetterApi.get(id)`                 | Record id                             | `DeadLetterRecord` or `undefined`                                     | [other consumer's record] -> `undefined` |

## Data Touched

| Table / Store  | Operation                       |
| -------------- | ------------------------------- |
| `dead_letters` | read, filtered by `consumer_id` |

## Design Decisions

Listing is scoped to the engine's `consumerId` and cursor-paged (`DEC-06`).
