# Design · `UC-01` `publishEvent()`

<!-- prettier-ignore -->
> | [🏠️](../../../README.md) | [03 · Design](../../README.md) | [Use Cases](../README.md) | [Specification](../../../01-requirements/03-use-case-details/publishEvent/README.md) | [Analysis](../../../02-analysis/use-cases/publishEvent/README.md) | **Design** | [Implementation](../../../04-implementation/use-cases/publishEvent/README.md) |
> |---|---|---|---|---|---|---|

![Sequence](sequence.svg) · Source: [sequence.puml](sequence.puml)

## Participants

| Design Class                          | Analysis Class        | Module                                   |
| ------------------------------------- | --------------------- | ---------------------------------------- |
| `HandlerContext.publish`              | `PublicationBoundary` | `@meridian/events`                       |
| `OutboxWriter`                        | `PublishEventControl` | `@meridian/events`                       |
| `OutboxStore` / `PostgresOutboxStore` | `EventRepository`     | `@meridian/events`, `@meridian/postgres` |
| `OutboxRelay`                         | `BrokerGateway`       | `@meridian/events`                       |
| `DeliverBatch` callback               | `BrokerGateway`       | host application                         |

## Contracts

| Interface / Event                                                 | Input                                                            | Output                                                    | Errors (`01` -> `03`)                                                                                                                                                 |
| ----------------------------------------------------------------- | ---------------------------------------------------------------- | --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `OutboxWriter.publish(tx, message)` / `publishMany(tx, messages)` | `OutboxMessage` (`type`, `payload`, optional `messageId`, `key`) | Message id(s) in input order                              | [message invalid] -> `MeridianError` before storage is touched; [business change rolls back] -> no record is kept; [engine without outbox] -> `OUTBOX_NOT_CONFIGURED` |
| `OutboxRelay.relayOnce()` / `start()`                             | Claimed `OutboxRecord` batch                                     | `RelayResult` `{claimed, delivered, retried, dead, more}` | [`deliverBatch` rejects or answers fewer outcomes] -> records `retry`; [`dead` outcome or attempts exhausted] -> state `DEAD`                                         |

## Data Touched

| Table / Store | Operation                                                                                                                                                          |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `outbox`      | insert in the domain transaction (idempotent per `(stream, message_id)`); relay claims `PENDING` -> `CLAIMED` and settles `DELIVERED` / `PENDING` (retry) / `DEAD` |

## Design Decisions

Append inside the domain transaction (`DEC-03`, `DEC-07`); relay woken by edge notification after commit plus level sweep (`DEC-08`); settlements are lease-fenced.
