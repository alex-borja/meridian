# Design · `UC-03` `deferEvent()`

<!-- prettier-ignore -->
> | [🏠️](../../../README.md) | [03 · Design](../../README.md) | [Use Cases](../README.md) | [Specification](../../../01-requirements/03-use-case-details/deferEvent/README.md) | [Analysis](../../../02-analysis/use-cases/deferEvent/README.md) | **Design** | [Implementation](../../../04-implementation/use-cases/deferEvent/README.md) |
> |---|---|---|---|---|---|---|

![Sequence](sequence.svg) · Source: [sequence.puml](sequence.puml)

## Participants

| Design Class                                | Analysis Class           | Module                                   |
| ------------------------------------------- | ------------------------ | ---------------------------------------- |
| `HandlerContext.deferUntil` / `DeferSignal` | `DeferEventControl`      | `@meridian/events`                       |
| `DeferralCoordinator`                       | `DeferEventControl`      | `@meridian/events`                       |
| `DeferralDrainer`                           | `DeferEventControl`      | `@meridian/events`                       |
| `DeferralStore` / `PostgresDeferralStore`   | `WaitingEventRepository` | `@meridian/events`, `@meridian/postgres` |
| `DeferralRecord`                            | `WaitingEvent`           | `@meridian/events`                       |
| `InboundDispatcher`                         | `EvaluateEventControl`   | `@meridian/events`                       |
| `EventEngine.process`                       | `DeliveryBoundary`       | `@meridian/events`                       |
| `WatermarkStore`, `TombstoneStore`          | `EntityStateRepository`  | `@meridian/events`                       |
| `EventEnvelope`                             | `DomainEvent`            | `@meridian/events`                       |

## Contracts

| Interface / Event                         | Input           | Output                                                             | Errors (`01` -> `03`)                                                                                                                                 |
| ----------------------------------------- | --------------- | ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `HandlerContext.deferUntil(key, reason?)` | Fulfillment key | Rolls back and parks the fact; result `deferred` with `waitingFor` | [deferral already `DEAD`] -> `dead_lettered` (recover through replay)                                                                                 |
| `HandlerContext.fulfill(key)`             | Fulfillment key | Wakes parked facts when the transaction commits                    |                                                                                                                                                       |
| `EventEngine.drainOnce()`                 | —               | `DrainResult` `{claimed, more}`                                    | [retryable failure] -> rescheduled with backoff; [claims reach `deferral.maxAttempts`] -> `DEAD` and dead letter; [stale lease] -> settlement ignored |

## Data Touched

| Table / Store  | Operation                                                                                  |
| -------------- | ------------------------------------------------------------------------------------------ |
| `deferrals`    | insert in its own transaction after the rollback; claim, reschedule, complete, mark `DEAD` |
| `fulfillments` | insert in the domain transaction; wakes `PARKED` records                                   |

## Design Decisions

Durable deferral queue with lease fencing and a post-schedule re-check that closes the lost-wake-up race (`DEC-05`); edge wake-up plus level sweep (`DEC-08`).
