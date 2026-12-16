# Design · `UC-06` `replayQuarantinedEvent()`

<!-- prettier-ignore -->
> | [🏠️](../../../README.md) | [03 · Design](../../README.md) | [Use Cases](../README.md) | [Specification](../../../01-requirements/03-use-case-details/replayQuarantinedEvent/README.md) | [Analysis](../../../02-analysis/use-cases/replayQuarantinedEvent/README.md) | **Design** | [Implementation](../../../04-implementation/use-cases/replayQuarantinedEvent/README.md) |
> |---|---|---|---|---|---|---|

![Sequence](sequence.svg) · Source: [sequence.puml](sequence.puml)

## Participants

| Design Class                                    | Analysis Class         | Module                                   |
| ----------------------------------------------- | ---------------------- | ---------------------------------------- |
| `DeadLetterApi` (`engine.deadLetters`)          | `OperatorConsole`      | `@meridian/events`                       |
| `createDeadLetterApi` (`replay`, `replayBatch`) | `ReplayEventControl`   | `@meridian/events`                       |
| `InboundDispatcher`                             | `EvaluateEventControl` | `@meridian/events`                       |
| `DeadLetterStore` / `PostgresDeadLetterStore`   | `QuarantineRepository` | `@meridian/events`, `@meridian/postgres` |
| `DeadLetterRecord`                              | `QuarantinedEvent`     | `@meridian/events`                       |

## Contracts

| Interface / Event                           | Input                                              | Output                             | Errors (`01` -> `03`)                                                                                                                                                                                                                                              |
| ------------------------------------------- | -------------------------------------------------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `DeadLetterApi.replay(id)`                  | Record id                                          | `DispatchResult`                   | [unknown id or other consumer] -> `MeridianError` `DEAD_LETTER_NOT_FOUND`; [`applied`, `duplicate`, `stale_ignored`, `ignored`, `tombstoned`, `deferred`] -> marked replayed; [`dead_lettered` again] -> stays unreplayed; [`retryable_error`] -> stays unreplayed |
| `DeadLetterApi.replayBatch({ids?, limit?})` | Ids, or the oldest `limit` (default 50) unreplayed | `ReplayBatchItem[]` `{id, result}` | Never throws: each failure becomes a `retryable_error` item                                                                                                                                                                                                        |

## Data Touched

| Table / Store  | Operation                                               |
| -------------- | ------------------------------------------------------- |
| `dead_letters` | read; set `replayed_at` on success                      |
| `deferrals`    | a `DEAD` record is revived when the replay defers again |

## Design Decisions

Replay re-dispatches the stored RAW envelope through the same pipeline with `source: replay` and one attempt, so nothing is bypassed (`DEC-06`).
