# 02 · Analysis

<!-- prettier-ignore -->
> | [🏠️](../README.md) | [00 · Domain](../00-domain-model/README.md) | [01 · Requirements](../01-requirements/README.md) | **02 · Analysis** | [03 · Design](../03-design/README.md) | [04 · Implementation](../04-implementation/README.md) | [05 · Quality](../05-quality/README.md) |
> |---|---|---|---|---|---|---|

Technology-agnostic `boundary` / `control` / `entity` classes grouped in acyclic packages. Stereotype colors: boundary blue, control green, entity and repository amber.

![Analysis packages](analysis-class-diagram.svg) · Source: [analysis-class-diagram.puml](analysis-class-diagram.puml)

## Package Dependencies

| Package       | Depends on    |
| ------------- | ------------- |
| `publication` | `shared`      |
| `consumption` | `shared`      |
| `operations`  | `consumption` |
| `lifecycle`   | `consumption` |
| `shared`      | -             |

`shared` holds the two entities (`DomainEvent`, `EventType`) used by both publication and consumption, which keeps those two packages independent of each other.

## Class Catalog

| Class                    | Stereotype | Package     | Responsibility                                                                                                                                                                                    |
| ------------------------ | ---------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PublicationBoundary`    | `boundary` | publication | Receives a fact together with its business change from the producing application and reports the publication outcome.                                                                             |
| `BrokerGateway`          | `boundary` | publication | External gateway through which recorded facts are handed to the message carrier.                                                                                                                  |
| `PublishEventControl`    | `control`  | publication | Validates a fact against its event type, records it with its business change, and hands it to the message carrier.                                                                                |
| `EventRepository`        | `entity`   | publication | Abstracts storage of recorded facts.                                                                                                                                                              |
| `DeliveryBoundary`       | `boundary` | consumption | Receives delivered facts and answers the carrier with acknowledge, redeliver or set-aside directives.                                                                                             |
| `ConsumerHandlerGateway` | `boundary` | consumption | External gateway to the consumer application's handler that applies a fact to its own data.                                                                                                       |
| `EvaluateEventControl`   | `control`  | consumption | Judges a delivered fact under its active `ConsistencyMode` (duplicate, older, superseded by deletion, unknown type, invalid, prerequisite or predecessor missing) and applies it when admissible. |
| `DeferEventControl`      | `control`  | consumption | Holds a fact whose prerequisite entity or preceding ordered step is unknown, resumes it after delay or arrival, and enforces the attempt limit.                                                   |
| `QuarantineEventControl` | `control`  | consumption | Sets unusable facts aside once per consumer and fact identity with a reason, and presents set-aside facts a page at a time.                                                                       |
| `EntityState`            | `entity`   | consumption | Latest applied fact per entity (and aspect): emission time, version or ordered step, operation.                                                                                                   |
| `DeletionRecord`         | `entity`   | consumption | Records that an entity was deleted, with deletion time and version.                                                                                                                               |
| `WaitingEvent`           | `entity`   | consumption | A fact held until its prerequisite entity is applied; carries attempt count and next attempt time.                                                                                                |
| `QuarantinedEvent`       | `entity`   | consumption | A fact set aside with reason, occurrence count, consumer, and replayed indication.                                                                                                                |
| `EntityStateRepository`  | `entity`   | consumption | Abstracts per-consumer knowledge of applied facts, latest entity state and deletion records.                                                                                                      |
| `WaitingEventRepository` | `entity`   | consumption | Abstracts storage of waiting facts and discovery of those due or released.                                                                                                                        |
| `QuarantineRepository`   | `entity`   | consumption | Abstracts storage and paged lookup of quarantined facts.                                                                                                                                          |
| `OperatorConsole`        | `boundary` | operations  | Operator-facing boundary to list and replay quarantined facts.                                                                                                                                    |
| `HealthBoundary`         | `boundary` | operations  | Presents the engine status, resumption activity and latest failure to the platform monitor.                                                                                                       |
| `ReplayEventControl`     | `control`  | operations  | Re-evaluates one or a batch of quarantined facts under the same rules and marks them replayed unless quarantined again.                                                                           |
| `CheckHealthControl`     | `control`  | operations  | Derives ok, degraded or stopped from the engine state and the resumption activity.                                                                                                                |
| `LifecycleBoundary`      | `boundary` | lifecycle   | Accepts start and stop requests from the host application and reports the resulting state.                                                                                                        |
| `EngineLifecycleControl` | `control`  | lifecycle   | Activates resumption of held facts and wake-up listening; stops them letting in-flight work finish; refuses a restart after stop.                                                                 |
| `DomainEvent`            | `entity`   | shared      | A fact about an entity: identity, type, emission time, optional version, operation, content.                                                                                                      |
| `EventType`              | `entity`   | shared      | Definition of a kind of fact: expected content shape, consistency mode, and prerequisite references.                                                                                              |
| `ConsistencyMode`        | `entity`   | shared      | Idempotent, Latest-Wins, or Ordered processing policy attached to an event type or consumer.                                                                                                      |

## Use-Case Analysis Index

| Code                                                                               | Use Case                                                                                              | Analysis (`1:1`)                                 |
| ---------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| [`UC-01`](../01-requirements/03-use-case-details/publishEvent/README.md)           | [`publishEvent()`](../01-requirements/03-use-case-details/publishEvent/README.md)                     | [🔍](use-cases/publishEvent/README.md)           |
| [`UC-02`](../01-requirements/03-use-case-details/deliverEvent/README.md)           | [`deliverEvent()`](../01-requirements/03-use-case-details/deliverEvent/README.md)                     | [🔍](use-cases/deliverEvent/README.md)           |
| [`UC-03`](../01-requirements/03-use-case-details/deferEvent/README.md)             | [`deferEvent()`](../01-requirements/03-use-case-details/deferEvent/README.md)                         | [🔍](use-cases/deferEvent/README.md)             |
| [`UC-04`](../01-requirements/03-use-case-details/quarantineEvent/README.md)        | [`quarantineEvent()`](../01-requirements/03-use-case-details/quarantineEvent/README.md)               | [🔍](use-cases/quarantineEvent/README.md)        |
| [`UC-05`](../01-requirements/03-use-case-details/listQuarantinedEvents/README.md)  | [`listQuarantinedEvents()`](../01-requirements/03-use-case-details/listQuarantinedEvents/README.md)   | [🔍](use-cases/listQuarantinedEvents/README.md)  |
| [`UC-06`](../01-requirements/03-use-case-details/replayQuarantinedEvent/README.md) | [`replayQuarantinedEvent()`](../01-requirements/03-use-case-details/replayQuarantinedEvent/README.md) | [🔍](use-cases/replayQuarantinedEvent/README.md) |
| [`UC-07`](../01-requirements/03-use-case-details/checkHealth/README.md)            | [`checkHealth()`](../01-requirements/03-use-case-details/checkHealth/README.md)                       | [🔍](use-cases/checkHealth/README.md)            |
| [`UC-08`](../01-requirements/03-use-case-details/startEngine/README.md)            | [`startEngine()`](../01-requirements/03-use-case-details/startEngine/README.md)                       | [🔍](use-cases/startEngine/README.md)            |
| [`UC-09`](../01-requirements/03-use-case-details/stopEngine/README.md)             | [`stopEngine()`](../01-requirements/03-use-case-details/stopEngine/README.md)                         | [🔍](use-cases/stopEngine/README.md)             |
