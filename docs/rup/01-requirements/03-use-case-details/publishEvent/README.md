# Meridian > `publishEvent()`

<!-- prettier-ignore -->
> | [🏠️](../../../README.md) | [01 · Requirements](../../README.md) | [Details](../README.md) | [Context](../../01-actors-use-cases/README.md#availability-context) | **Specification** | [Analysis](../../../02-analysis/use-cases/publishEvent/README.md) | [Design](../../../03-design/use-cases/publishEvent/README.md) | [Implementation](../../../04-implementation/use-cases/publishEvent/README.md) |
> |---|---|---|---|---|---|---|---|

![Specification](specification.svg) · Source: [specification.puml](specification.puml)

## Use Case Information

| Attribute            | Value                                                                             |
| -------------------- | --------------------------------------------------------------------------------- |
| **Code**             | `UC-01`                                                                           |
| **Primary Actor**    | Producer Application                                                              |
| **Secondary Actors** | Message Broker                                                                    |
| **Goal**             | Make a fact available to other services only if its business change is committed. |
| **Type**             | Concrete, essential                                                               |
| **Business Rules**   | —                                                                                 |

## Context & Guarantees

Record a fact together with its business change; it reaches the Message Broker only if the change commits.

- **Preconditions**: ENGINE_RUNNING; Producer Application introduces a fact of a defined event type together with its business change.
- **Success**: The change and the fact are recorded together; the fact is handed to the Message Broker at least once; context stays ENGINE_RUNNING.
- **Failure / no-op**: The business change is not committed and nothing is published.

## Prototype

| Data                  | Direction | Meaning                                            |
| --------------------- | --------- | -------------------------------------------------- |
| `Event type`          | Input     | Defined kind of fact                               |
| `Fact content`        | Input     | Business data of the fact, matching the event type |
| `Entity reference`    | Input     | Entity the fact is about, with optional version    |
| `Business change`     | Input     | Change committed together with the fact            |
| `Publication outcome` | Output    | Confirmation or rejection reason                   |
