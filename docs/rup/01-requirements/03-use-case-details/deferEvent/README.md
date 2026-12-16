# Meridian > `deferEvent()`

<!-- prettier-ignore -->
> | [🏠️](../../../README.md) | [01 · Requirements](../../README.md) | [Details](../README.md) | [Context](../../01-actors-use-cases/README.md#availability-context) | **Specification** | [Analysis](../../../02-analysis/use-cases/deferEvent/README.md) | [Design](../../../03-design/use-cases/deferEvent/README.md) | [Implementation](../../../04-implementation/use-cases/deferEvent/README.md) |
> |---|---|---|---|---|---|---|---|

![Specification](specification.svg) · Source: [specification.puml](specification.puml)

## Use Case Information

| Attribute            | Value                                                                                                           |
| -------------------- | --------------------------------------------------------------------------------------------------------------- |
| **Code**             | `UC-03`                                                                                                         |
| **Primary Actor**    | Message Broker (via [UC-02](../deliverEvent/README.md))                                                         |
| **Secondary Actors** | —                                                                                                               |
| **Goal**             | Avoid applying a fact before its prerequisite entity or preceding ordered step exists, without losing the fact. |
| **Type**             | Abstract (conditional extension of [UC-02](../deliverEvent/README.md))                                          |
| **Business Rules**   | BR-04, BR-08                                                                                                    |

## Context & Guarantees

Hold a fact whose prerequisite entity or preceding ordered step is unknown; re-attempt after a delay or as soon as it is applied; after bounded attempts quarantine it.

- **Preconditions**: ENGINE_RUNNING during [UC-02](../deliverEvent/README.md) judgement with [prerequisite unknown or preceding step missing], or FACT_WAITING when a re-attempt is due.
- **Success**: The fact is held (FACT_WAITING) or re-evaluated once the prerequisite or preceding step is applied.
- **Failure / no-op**: When the attempt limit is reached the fact is quarantined ([UC-04](../quarantineEvent/README.md)); the fact is never applied while its prerequisite or preceding step is unknown.

## Prototype

| Data                     | Direction | Meaning                                                     |
| ------------------------ | --------- | ----------------------------------------------------------- |
| `Waiting fact`           | Input     | Fact whose prerequisite entity or preceding step is unknown |
| `Prerequisite reference` | Input     | Entity or preceding step that must be applied first         |
| `Waiting outcome`        | Output    | Held, resumed for evaluation, or limit reached              |
