# Meridian > `checkHealth()`

<!-- prettier-ignore -->
> | [🏠️](../../../README.md) | [01 · Requirements](../../README.md) | [Details](../README.md) | [Context](../../01-actors-use-cases/README.md#availability-context) | **Specification** | [Analysis](../../../02-analysis/use-cases/checkHealth/README.md) | [Design](../../../03-design/use-cases/checkHealth/README.md) | [Implementation](../../../04-implementation/use-cases/checkHealth/README.md) |
> |---|---|---|---|---|---|---|---|

![Specification](specification.svg) · Source: [specification.puml](specification.puml)

## Use Case Information

| Attribute            | Value                                                         |
| -------------------- | ------------------------------------------------------------- |
| **Code**             | `UC-07`                                                       |
| **Primary Actor**    | Platform Monitor                                              |
| **Secondary Actors** | —                                                             |
| **Goal**             | Let the Platform Monitor judge whether the service is usable. |
| **Type**             | Concrete                                                      |
| **Business Rules**   | —                                                             |

## Context & Guarantees

Present whether the engine is ok, degraded or stopped, with the state of its resumption activity and the latest failure.

- **Preconditions**: Any context; Platform Monitor requests health.
- **Success**: Status, resumption activity state and latest failure (if any) are presented; context unchanged.
- **Failure / no-op**: None; the answer is immediate and never fails.

## Prototype

| Data             | Direction | Meaning                          |
| ---------------- | --------- | -------------------------------- |
| `Health request` | Input     | Request for current status       |
| `Status`         | Output    | ok, degraded or stopped          |
| `Activity`       | Output    | State of the resumption activity |
| `Latest failure` | Output    | Message and time, when any       |
