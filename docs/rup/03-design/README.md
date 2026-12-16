# 03 · Design

<!-- prettier-ignore -->
> | [🏠️](../README.md) | [00 · Domain](../00-domain-model/README.md) | [01 · Requirements](../01-requirements/README.md) | [02 · Analysis](../02-analysis/README.md) | **03 · Design** | [04 · Implementation](../04-implementation/README.md) | [05 · Quality](../05-quality/README.md) |
> |---|---|---|---|---|---|---|

## Architecture and Key Decisions

**Meridian** (`@meridian/*`) is a pure-TypeScript (strict, dual ESM + CJS) toolkit for Node >= 20.19. Four packages form an acyclic graph enforced by `tests/architecture/dependency-graph.spec.ts`. Transports (webhooks, queues, logs) are not packages: each recipe normalizes its message into an `EventEnvelope` and calls `engine.process(envelope)`.

1. **Four acyclic packages (`DEC-01`)**: `@meridian/core` has no dependencies; `@meridian/events` depends on `core`; `@meridian/postgres` and `@meridian/testing` depend on `core` and `events`.
2. **Transport-agnostic engine (`DEC-02`)**: `process` never throws; every outcome is a `DispatchResult` status the transport maps to acknowledge or redeliver.
3. **One domain transaction (`DEC-03`)**: the handler's `ctx.tx` is the same transaction used by inbox claim, watermarks, tombstones, fulfillments, deferrals' wake-ups and the outbox.
4. **Pluggable consistency strategies (`DEC-04`)**: `idempotent`, `state` and `ordered` implement `ConsistencyStrategy` and are chosen per event definition.
5. **Durable deferral queue (`DEC-05`)** woken by edge and level triggers (`DEC-08`), **deduplicated dead letters with raw-envelope replay (`DEC-06`)**, **opt-in transactional outbox (`DEC-07`)**, and **storage ports with a shared conformance suite (`DEC-09`)**.

Further pages: [Modular design evaluation](modular-design-evaluation.md) · [Project configuration](project-configuration.md).

## Canonical Taxonomy

| Package              | Role                                                                                                                            | Standalone use                |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- |
| `@meridian/core`     | `loadConfig` + config sources, `HybridTriggerLoop`, error classes, `Logger`, `TelemetrySink`                                    | Service utilities             |
| `@meridian/events`   | Ports, `defineEvent`, strategies, `createEventEngine`, dead-letter API, in-memory storage; `./outbox` writer and relay          | Engine with in-memory storage |
| `@meridian/postgres` | `createPostgresStorage`, transaction bridges, migrations, wake notifier, prune, outbox store; `./prisma` `./drizzle` `./kysely` | Durable storage               |
| `@meridian/testing`  | `assertConverges`, `createChaosHarness`, storage conformance suite                                                              | Verification                  |

## Structural Diagrams

| View       | Diagram                                                                                             |
| ---------- | --------------------------------------------------------------------------------------------------- |
| Classes    | [class-diagram.puml](class-diagram.puml) · ![Class diagram](class-diagram.svg)                      |
| Components | [components/components.puml](components/components.puml) · ![Components](components/components.svg) |
| Data model | [data-model/data-model.puml](data-model/data-model.puml) · ![Data model](data-model/data-model.svg) |
| Deployment | [deployment/deployment.puml](deployment/deployment.puml) · ![Deployment](deployment/deployment.svg) |

## Design Mechanisms

| Mechanism          | Realization                                                                                                                           |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| Claim-first inbox  | `InboxStore.claim` inside the handler transaction; skip decisions commit the claim, handler errors roll it back                       |
| Entity exclusivity | `EntityLockProvider.lockAll` takes keys in canonical order (`FR-4`)                                                                   |
| Consistency modes  | `IdempotentStrategy`, `StateConvergenceStrategy`, `OrderedSequenceStrategy` resolved by `createStrategyRegistry`                      |
| Deferral queue     | `ctx.deferUntil(key)` -> `DeferSignal` -> rollback -> `DeferralCoordinator.schedule` -> `DeferralDrainer` claims with lease fencing   |
| Wake-up            | `ctx.fulfill(key)` -> `DeferralStore.fulfill` in the domain transaction -> `WakeNotifier.notify`; level sweep via `HybridTriggerLoop` |
| Quarantine         | `DeadLetterWriter` upserts by `(consumerId, messageId)` with `occurrences`; `DeadLetterApi` lists, replays and deletes                |
| Outbox             | `OutboxWriter.publish` inside the domain transaction; `OutboxRelay` claims, calls `deliverBatch`, settles with lease fencing          |
| Schema evolution   | `defineEvent` schema + `upcast`, applied once to the RAW envelope                                                                     |
| Observability      | `EngineHooks` (`onDecision`, `onError`, `onDeferred`, `onDeadLetter`) isolated from results; `TelemetrySink`                          |

## Analysis -> Design

| Analysis Class                                | Design Realization                                                               |
| --------------------------------------------- | -------------------------------------------------------------------------------- |
| `PublicationBoundary`                         | `OutboxWriter`, `HandlerContext.publish` (`@meridian/events/outbox`)             |
| `PublishEventControl`                         | `createOutboxWriter` (`publish`, `publishMany`)                                  |
| `EventRepository`                             | `OutboxStore` (`@meridian/events`), `PostgresOutboxStore` (`@meridian/postgres`) |
| `BrokerGateway`                               | `DeliverBatch` callback supplied by the host, driven by `OutboxRelay`            |
| `DeliveryBoundary`                            | `EventEngine.process` / `processBatch`                                           |
| `EvaluateEventControl`                        | `InboundDispatcher`, `EnvelopePipeline`, `ConsistencyStrategy`                   |
| `DomainEvent`, `EventType`, `ConsistencyMode` | `EventEnvelope`, `EventDefinition` (`defineEvent`), strategy registry            |
| `EntityStateRepository`                       | `InboxStore`, `WatermarkStore`, `TombstoneStore`, `EntityLockProvider`           |
| `EntityState`, `DeletionRecord`               | `EntityPosition` stored as watermark and tombstone                               |
| `ConsumerHandlerGateway`                      | `EventHandler` registered with `engine.handle`                                   |
| `DeferEventControl`                           | `DeferralCoordinator`, `DeferralDrainer`, `WakeNotifier`                         |
| `WaitingEvent`, `WaitingEventRepository`      | `DeferralRecord`, `DeferralStore`                                                |
| `QuarantineEventControl`                      | `DeadLetterWriter`, `DeadLetterApi.list`                                         |
| `QuarantinedEvent`, `QuarantineRepository`    | `DeadLetterRecord`, `DeadLetterStore`                                            |
| `OperatorConsole`                             | `DeadLetterApi` (`engine.deadLetters`)                                           |
| `ReplayEventControl`                          | `DeadLetterApi.replay` / `replayBatch`                                           |
| `HealthBoundary`, `CheckHealthControl`        | `EventEngine.health`                                                             |
| `LifecycleBoundary`, `EngineLifecycleControl` | `EventEngine.start` / `stop` (composition root `createEventEngine`)              |

## Sequences (1:1)

| Code                                                                               | Use Case                                                                                              | Design (`1:1`)                                   |
| ---------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| [`UC-01`](../01-requirements/03-use-case-details/publishEvent/README.md)           | [`publishEvent()`](../01-requirements/03-use-case-details/publishEvent/README.md)                     | [🏗️](use-cases/publishEvent/README.md)           |
| [`UC-02`](../01-requirements/03-use-case-details/deliverEvent/README.md)           | [`deliverEvent()`](../01-requirements/03-use-case-details/deliverEvent/README.md)                     | [🏗️](use-cases/deliverEvent/README.md)           |
| [`UC-03`](../01-requirements/03-use-case-details/deferEvent/README.md)             | [`deferEvent()`](../01-requirements/03-use-case-details/deferEvent/README.md)                         | [🏗️](use-cases/deferEvent/README.md)             |
| [`UC-04`](../01-requirements/03-use-case-details/quarantineEvent/README.md)        | [`quarantineEvent()`](../01-requirements/03-use-case-details/quarantineEvent/README.md)               | [🏗️](use-cases/quarantineEvent/README.md)        |
| [`UC-05`](../01-requirements/03-use-case-details/listQuarantinedEvents/README.md)  | [`listQuarantinedEvents()`](../01-requirements/03-use-case-details/listQuarantinedEvents/README.md)   | [🏗️](use-cases/listQuarantinedEvents/README.md)  |
| [`UC-06`](../01-requirements/03-use-case-details/replayQuarantinedEvent/README.md) | [`replayQuarantinedEvent()`](../01-requirements/03-use-case-details/replayQuarantinedEvent/README.md) | [🏗️](use-cases/replayQuarantinedEvent/README.md) |
| [`UC-07`](../01-requirements/03-use-case-details/checkHealth/README.md)            | [`checkHealth()`](../01-requirements/03-use-case-details/checkHealth/README.md)                       | [🏗️](use-cases/checkHealth/README.md)            |
| [`UC-08`](../01-requirements/03-use-case-details/startEngine/README.md)            | [`startEngine()`](../01-requirements/03-use-case-details/startEngine/README.md)                       | [🏗️](use-cases/startEngine/README.md)            |
| [`UC-09`](../01-requirements/03-use-case-details/stopEngine/README.md)             | [`stopEngine()`](../01-requirements/03-use-case-details/stopEngine/README.md)                         | [🏗️](use-cases/stopEngine/README.md)             |
