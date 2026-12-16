# Meridian — Architecture Documentation (RUP)

> **Meridian** is a small toolkit of four standalone libraries that lets a service converge on the right state from facts that arrive duplicated, late or out of order. It imposes no application layout: the host passes each delivered fact to the delivery engine and receives an explicit result; held, set-aside and published facts are recoverable.

Structural decisions:

1. **Four acyclic packages**: service utilities, the delivery engine with in-memory storage and optional publication, a durable storage implementation, and a verification kit. Transports are recipes, not packages.
2. **Atomic effect**: a fact is applied and recorded in one transaction with the consumer's own change; published facts follow committed business changes.
3. **Configurable consistency modes**: each event type chooses idempotent, state-convergent (latest wins, deletion wins) or strictly ordered evaluation, with held facts for missing prerequisites.
4. **Explicit results**: every delivery ends in a named status the host maps to acknowledge or redeliver; unusable facts are quarantined for an operator to list and replay.

## Disciplines

| #    | Discipline                                    | Contents                                                                                                      |
| ---- | --------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `00` | [Domain Model](00-domain-model/README.md)     | Domain concepts, entity states, glossary, and business rules (`BR-01`..`BR-08`).                              |
| `01` | [Requirements](01-requirements/README.md)     | Actors & use cases, availability context, prioritization, specs, structuring, and supplementary requirements. |
| `02` | [Analysis](02-analysis/README.md)             | Acyclic packages, stereotyped analysis classes, and 1:1 collaborations.                                       |
| `03` | [Design](03-design/README.md)                 | Architecture, canonical taxonomy, modular evaluation, structural diagrams, and 1:1 sequences.                 |
| `04` | [Implementation](04-implementation/README.md) | 1:1 implementation sheets, code map, and deliberate deviations/gaps.                                          |
| `05` | [Quality](05-quality/README.md)               | Verification strategy, architectural decisions, and traceability.                                             |

## 1:1 Traceability

Use-case names are domain vocabulary. Their public entry points: UC-01 `ctx.publish`, UC-02 `engine.process`, UC-03 `ctx.deferUntil`, UC-04 automatic on poison or exhausted attempts, UC-05/06 `engine.deadLetters.list` / `replay`, UC-07 `engine.health`, UC-08/09 `engine.start` / `stop`.

Legend: `✅` implemented · `📐` designed · `🔍` analyzed · `⏳` planned.

| Code    | Use Case                   | Detail                                                                     | Analysis (`1:1`)                                             | Design (`1:1`)                                             | Implementation (`1:1`)                                             | Status |
| ------- | -------------------------- | -------------------------------------------------------------------------- | ------------------------------------------------------------ | ---------------------------------------------------------- | ------------------------------------------------------------------ | ------ |
| `UC-01` | `publishEvent()`           | [📋](01-requirements/03-use-case-details/publishEvent/README.md)           | [🔍](02-analysis/use-cases/publishEvent/README.md)           | [🏗️](03-design/use-cases/publishEvent/README.md)           | [💻](04-implementation/use-cases/publishEvent/README.md)           | ✅     |
| `UC-02` | `deliverEvent()`           | [📋](01-requirements/03-use-case-details/deliverEvent/README.md)           | [🔍](02-analysis/use-cases/deliverEvent/README.md)           | [🏗️](03-design/use-cases/deliverEvent/README.md)           | [💻](04-implementation/use-cases/deliverEvent/README.md)           | ✅     |
| `UC-03` | `deferEvent()`             | [📋](01-requirements/03-use-case-details/deferEvent/README.md)             | [🔍](02-analysis/use-cases/deferEvent/README.md)             | [🏗️](03-design/use-cases/deferEvent/README.md)             | [💻](04-implementation/use-cases/deferEvent/README.md)             | ✅     |
| `UC-04` | `quarantineEvent()`        | [📋](01-requirements/03-use-case-details/quarantineEvent/README.md)        | [🔍](02-analysis/use-cases/quarantineEvent/README.md)        | [🏗️](03-design/use-cases/quarantineEvent/README.md)        | [💻](04-implementation/use-cases/quarantineEvent/README.md)        | ✅     |
| `UC-05` | `listQuarantinedEvents()`  | [📋](01-requirements/03-use-case-details/listQuarantinedEvents/README.md)  | [🔍](02-analysis/use-cases/listQuarantinedEvents/README.md)  | [🏗️](03-design/use-cases/listQuarantinedEvents/README.md)  | [💻](04-implementation/use-cases/listQuarantinedEvents/README.md)  | ✅     |
| `UC-06` | `replayQuarantinedEvent()` | [📋](01-requirements/03-use-case-details/replayQuarantinedEvent/README.md) | [🔍](02-analysis/use-cases/replayQuarantinedEvent/README.md) | [🏗️](03-design/use-cases/replayQuarantinedEvent/README.md) | [💻](04-implementation/use-cases/replayQuarantinedEvent/README.md) | ✅     |
| `UC-07` | `checkHealth()`            | [📋](01-requirements/03-use-case-details/checkHealth/README.md)            | [🔍](02-analysis/use-cases/checkHealth/README.md)            | [🏗️](03-design/use-cases/checkHealth/README.md)            | [💻](04-implementation/use-cases/checkHealth/README.md)            | ✅     |
| `UC-08` | `startEngine()`            | [📋](01-requirements/03-use-case-details/startEngine/README.md)            | [🔍](02-analysis/use-cases/startEngine/README.md)            | [🏗️](03-design/use-cases/startEngine/README.md)            | [💻](04-implementation/use-cases/startEngine/README.md)            | ✅     |
| `UC-09` | `stopEngine()`             | [📋](01-requirements/03-use-case-details/stopEngine/README.md)             | [🔍](02-analysis/use-cases/stopEngine/README.md)             | [🏗️](03-design/use-cases/stopEngine/README.md)             | [💻](04-implementation/use-cases/stopEngine/README.md)             | ✅     |
