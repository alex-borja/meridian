# Meridian > `deliverEvent()`

<!-- prettier-ignore -->
> | [🏠️](../../../README.md) | [01 · Requirements](../../README.md) | [Details](../README.md) | [Context](../../01-actors-use-cases/README.md#availability-context) | **Specification** | [Analysis](../../../02-analysis/use-cases/deliverEvent/README.md) | [Design](../../../03-design/use-cases/deliverEvent/README.md) | [Implementation](../../../04-implementation/use-cases/deliverEvent/README.md) |
> |---|---|---|---|---|---|---|---|

![Specification](specification.svg) · Source: [specification.puml](specification.puml)

## Use Case Information

| Attribute            | Value                                                                                              |
| -------------------- | -------------------------------------------------------------------------------------------------- |
| **Code**             | `UC-02`                                                                                            |
| **Primary Actor**    | Message Broker                                                                                     |
| **Secondary Actors** | Consumer Application                                                                               |
| **Goal**             | Apply each delivered fact to the consuming service at most once under the active consistency mode. |
| **Type**             | Concrete, essential                                                                                |
| **Business Rules**   | BR-01, BR-02, BR-03, BR-07, BR-08                                                                  |

## Context & Guarantees

Evaluate a delivered fact under the configured consistency mode (idempotent, latest-wins, or ordered): apply it via the consumer handler, or ignore it as duplicate, older, superseded by deletion or of unknown type.

- **Preconditions**: ENGINE_RUNNING; Message Broker delivers a fact for a consumer.
- **Success**: The fact is applied by the Consumer Application handler, or ignored with a recorded decision; delivery is settled; context stays ENGINE_RUNNING.
- **Failure / no-op**: Waiting ([UC-03](../deferEvent/README.md)) or quarantined ([UC-04](../quarantineEvent/README.md)) outcomes leave the fact unapplied; a failing handler requests redelivery until its attempts are exhausted, then the fact is quarantined.

## Prototype

| Data                | Direction | Meaning                                                                                 |
| ------------------- | --------- | --------------------------------------------------------------------------------------- |
| `Delivered fact`    | Input     | Fact with identity, event type, entity reference, emission time, optional version       |
| `Consumer identity` | Input     | Consuming service judging the fact                                                      |
| `Consistency mode`  | Input     | Idempotent, latest-wins, or ordered rule set governing evaluation                       |
| `Judgement`         | Output    | Applied, duplicate, older, superseded by deletion, unknown type, waiting or quarantined |
| `Delivery outcome`  | Output    | Settled, redelivery requested or quarantined                                            |
