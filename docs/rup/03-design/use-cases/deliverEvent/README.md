# Design · `UC-02` `deliverEvent()`

<!-- prettier-ignore -->
> | [🏠️](../../../README.md) | [03 · Design](../../README.md) | [Use Cases](../README.md) | [Specification](../../../01-requirements/03-use-case-details/deliverEvent/README.md) | [Analysis](../../../02-analysis/use-cases/deliverEvent/README.md) | **Design** | [Implementation](../../../04-implementation/use-cases/deliverEvent/README.md) |
> |---|---|---|---|---|---|---|

![Sequence](sequence.svg) · Source: [sequence.puml](sequence.puml)

## Participants

| Design Class                                                                  | Analysis Class                  | Module             |
| ----------------------------------------------------------------------------- | ------------------------------- | ------------------ |
| `EventEngine.process`                                                         | `DeliveryBoundary`              | `@meridian/events` |
| `EnvelopePipeline`, `InboundDispatcher`                                       | `EvaluateEventControl`          | `@meridian/events` |
| `EventDefinition` (`defineEvent`)                                             | `EventType`                     | `@meridian/events` |
| `IdempotentStrategy` / `StateConvergenceStrategy` / `OrderedSequenceStrategy` | `ConsistencyMode`               | `@meridian/events` |
| `EventEnvelope`                                                               | `DomainEvent`                   | `@meridian/events` |
| `InboxStore`, `WatermarkStore`, `TombstoneStore`, `EntityLockProvider`        | `EntityStateRepository`         | `@meridian/events` |
| `EntityPosition`                                                              | `EntityState`, `DeletionRecord` | `@meridian/events` |
| `EventHandler`                                                                | `ConsumerHandlerGateway`        | host application   |

## Contracts

| Interface / Event                                     | Input             | Output                                                                     | Errors (`01` -> `03`)                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ----------------------------------------------------- | ----------------- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `EventEngine.process(envelope, {attempt?})`           | `EventEnvelope`   | `DispatchResult` `{status, messageId, type, reason?, waitingFor?, error?}` | Never throws. [empty `messageId`] -> `rejected` (`NonRetryableError` `INVALID_ENVELOPE`, nothing stored, observed); [already applied] -> `duplicate`; [older] -> `stale_ignored`; [deleted at or after] -> `tombstoned`; [unknown type, policy `ignore`] -> `ignored`; [prerequisite or predecessor missing] -> `deferred`; [content invalid] -> `dead_lettered`; [handler fails, attempts remain] -> transaction rolled back, `retryable_error` |
| `EventEngine.processBatch(envelopes, {concurrency?})` | `EventEnvelope[]` | `DispatchResult[]` in input order                                          | One failure never affects the others                                                                                                                                                                                                                                                                                                                                                                                                             |

## Data Touched

| Table / Store  | Operation                                                       |
| -------------- | --------------------------------------------------------------- |
| `inbox`        | insert (claim-first; rolled back with the handler)              |
| `watermarks`   | read and upsert on `applied` (`state` and `ordered` modes only) |
| `tombstones`   | read; insert on a delete (`state` mode)                         |
| `fulfillments` | insert on an applied ordered step                               |

## Design Decisions

Claim-first inbox and canonical entity locks inside the handler transaction (`DEC-03`); evaluation branches on the strategy chosen by the event definition: `idempotent` (inbox only), `state` (watermark and tombstone comparison) or `ordered` (contiguous sequence) (`DEC-04`).
