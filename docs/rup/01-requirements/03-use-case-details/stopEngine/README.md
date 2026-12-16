# Meridian > `stopEngine()`

<!-- prettier-ignore -->
> | [🏠️](../../../README.md) | [01 · Requirements](../../README.md) | [Details](../README.md) | [Context](../../01-actors-use-cases/README.md#availability-context) | **Specification** | [Analysis](../../../02-analysis/use-cases/stopEngine/README.md) | [Design](../../../03-design/use-cases/stopEngine/README.md) | [Implementation](../../../04-implementation/use-cases/stopEngine/README.md) |
> |---|---|---|---|---|---|---|---|

![Specification](specification.svg) · Source: [specification.puml](specification.puml)

## Use Case Information

| Attribute            | Value                                            |
| -------------------- | ------------------------------------------------ |
| **Code**             | `UC-09`                                          |
| **Primary Actor**    | Host Application                                 |
| **Secondary Actors** | —                                                |
| **Goal**             | Shut down without losing or half-applying facts. |
| **Type**             | Concrete, essential                              |
| **Business Rules**   | —                                                |

## Context & Guarantees

Let in-flight work finish, stop resumption and wake-up listening, and release the wake channel; the engine cannot be started again.

- **Preconditions**: ENGINE_RUNNING; Host Application requests stop.
- **Success**: In-flight work completes, resumption stops, the wake channel is released; context becomes ENGINE_STOPPED. Stopping twice changes nothing.
- **Failure / no-op**: Work not finished within the optional grace period is abandoned and re-evaluated later; the hosting process is never terminated.

## Prototype

| Data           | Direction | Meaning                                  |
| -------------- | --------- | ---------------------------------------- |
| `Stop request` | Input     | Request to stop                          |
| `Stop outcome` | Output    | Stopped, with note of any abandoned work |
