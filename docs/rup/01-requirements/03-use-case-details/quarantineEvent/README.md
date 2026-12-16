# Meridian > `quarantineEvent()`

<!-- prettier-ignore -->
> | [🏠️](../../../README.md) | [01 · Requirements](../../README.md) | [Details](../README.md) | [Context](../../01-actors-use-cases/README.md#availability-context) | **Specification** | [Analysis](../../../02-analysis/use-cases/quarantineEvent/README.md) | [Design](../../../03-design/use-cases/quarantineEvent/README.md) | [Implementation](../../../04-implementation/use-cases/quarantineEvent/README.md) |
> |---|---|---|---|---|---|---|---|

![Specification](specification.svg) · Source: [specification.puml](specification.puml)

## Use Case Information

| Attribute            | Value                                                                                                       |
| -------------------- | ----------------------------------------------------------------------------------------------------------- |
| **Code**             | `UC-04`                                                                                                     |
| **Primary Actor**    | Message Broker (via [UC-02](../deliverEvent/README.md)/[UC-03](../deferEvent/README.md))                    |
| **Secondary Actors** | —                                                                                                           |
| **Goal**             | Keep unusable facts available for operator review instead of losing them or blocking delivery.              |
| **Type**             | Abstract (conditional extension of [UC-02](../deliverEvent/README.md) and [UC-03](../deferEvent/README.md)) |
| **Business Rules**   | BR-04, BR-05, BR-06                                                                                         |

## Context & Guarantees

Set a fact aside once per consumer and fact identity with a reason when its content is invalid, its type is unknown, its waiting limit is reached or delivery attempts are exhausted.

- **Preconditions**: ENGINE_RUNNING or FACT_WAITING with [invalid content], [unknown type], [waiting limit reached] or [delivery attempts exhausted].
- **Success**: The fact is recorded once for that consumer and fact identity with its reason, delivery is settled, context becomes FACT_QUARANTINED.
- **Failure / no-op**: A repeated unusable fact already set aside for that consumer is consolidated into one record with an occurrence count.

## Prototype

| Data            | Direction | Meaning                     |
| --------------- | --------- | --------------------------- |
| `Unusable fact` | Input     | Fact that cannot be applied |
| `Reason`        | Output    | Human-readable cause        |
