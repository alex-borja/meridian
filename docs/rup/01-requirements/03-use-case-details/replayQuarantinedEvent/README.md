# Meridian > `replayQuarantinedEvent()`

<!-- prettier-ignore -->
> | [🏠️](../../../README.md) | [01 · Requirements](../../README.md) | [Details](../README.md) | [Context](../../01-actors-use-cases/README.md#availability-context) | **Specification** | [Analysis](../../../02-analysis/use-cases/replayQuarantinedEvent/README.md) | [Design](../../../03-design/use-cases/replayQuarantinedEvent/README.md) | [Implementation](../../../04-implementation/use-cases/replayQuarantinedEvent/README.md) |
> |---|---|---|---|---|---|---|---|

![Specification](specification.svg) · Source: [specification.puml](specification.puml)

## Use Case Information

| Attribute            | Value                                                                     |
| -------------------- | ------------------------------------------------------------------------- |
| **Code**             | `UC-06`                                                                   |
| **Primary Actor**    | Operator                                                                  |
| **Secondary Actors** | Consumer Application                                                      |
| **Goal**             | Recover one or a batch of quarantined facts once their cause is resolved. |
| **Type**             | Concrete (includes [UC-02](../deliverEvent/README.md))                    |
| **Business Rules**   | BR-01, BR-02, BR-03, BR-06                                                |

## Context & Guarantees

Re-evaluate one quarantined fact, or a batch chosen by identity or as the oldest unreplayed facts, under the same rules; marks them replayed unless quarantined again.

- **Preconditions**: FACT_QUARANTINED; Operator identifies one quarantined fact by consumer and fact identity, or selects a batch.
- **Success**: Each selected fact is re-evaluated ([UC-02](../deliverEvent/README.md)) and marked replayed; context returns to ENGINE_RUNNING.
- **Failure / no-op**: If a single fact is not found it is refused; a batch never aborts, each fact reports its own outcome; if quarantined again it stays unreplayed and context stays FACT_QUARANTINED.

## Prototype

| Data             | Direction | Meaning                                                         |
| ---------------- | --------- | --------------------------------------------------------------- |
| `Consumer`       | Input     | Consuming service owning the quarantined fact(s)                |
| `Fact selection` | Input     | Single fact identity, identity list, or batch size              |
| `Replay outcome` | Output    | Applied, ignored, waiting again, quarantined again or not found |
