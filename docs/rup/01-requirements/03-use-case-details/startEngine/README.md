# Meridian > `startEngine()`

<!-- prettier-ignore -->
> | [🏠️](../../../README.md) | [01 · Requirements](../../README.md) | [Details](../README.md) | [Context](../../01-actors-use-cases/README.md#availability-context) | **Specification** | [Analysis](../../../02-analysis/use-cases/startEngine/README.md) | [Design](../../../03-design/use-cases/startEngine/README.md) | [Implementation](../../../04-implementation/use-cases/startEngine/README.md) |
> |---|---|---|---|---|---|---|---|

![Specification](specification.svg) · Source: [specification.puml](specification.puml)

## Use Case Information

| Attribute            | Value                                                             |
| -------------------- | ----------------------------------------------------------------- |
| **Code**             | `UC-08`                                                           |
| **Primary Actor**    | Host Application                                                  |
| **Secondary Actors** | —                                                                 |
| **Goal**             | Bring the engine to a state where held facts resume on their own. |
| **Type**             | Concrete, essential                                               |
| **Business Rules**   | —                                                                 |

## Context & Guarantees

Activate resumption of waiting facts and wake-up listening so the engine settles deliveries and re-evaluates held facts.

- **Preconditions**: ENGINE_STOPPED; Host Application requests start.
- **Success**: Resumption is active and listens for wake-ups; context becomes ENGINE_RUNNING. Starting an engine that is already running changes nothing.
- **Failure / no-op**: An engine that was stopped cannot be started again; the request is refused.

## Prototype

| Data            | Direction | Meaning                    |
| --------------- | --------- | -------------------------- |
| `Start request` | Input     | Request to start           |
| `Start outcome` | Output    | Running, or refusal reason |
