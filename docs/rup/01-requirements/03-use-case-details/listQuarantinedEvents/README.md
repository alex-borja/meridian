# Meridian > `listQuarantinedEvents()`

<!-- prettier-ignore -->
> | [🏠️](../../../README.md) | [01 · Requirements](../../README.md) | [Details](../README.md) | [Context](../../01-actors-use-cases/README.md#availability-context) | **Specification** | [Analysis](../../../02-analysis/use-cases/listQuarantinedEvents/README.md) | [Design](../../../03-design/use-cases/listQuarantinedEvents/README.md) | [Implementation](../../../04-implementation/use-cases/listQuarantinedEvents/README.md) |
> |---|---|---|---|---|---|---|---|

![Specification](specification.svg) · Source: [specification.puml](specification.puml)

## Use Case Information

| Attribute            | Value                                                       |
| -------------------- | ----------------------------------------------------------- |
| **Code**             | `UC-05`                                                     |
| **Primary Actor**    | Operator                                                    |
| **Secondary Actors** | —                                                           |
| **Goal**             | Let the Operator review which facts were set aside and why. |
| **Type**             | Concrete                                                    |
| **Business Rules**   | BR-06                                                       |

## Context & Guarantees

Present a consumer's quarantined facts oldest first, one page at a time.

- **Preconditions**: ENGINE_RUNNING or FACT_QUARANTINED; Operator introduces a page size and, after the first page, the continuation point.
- **Success**: Matching quarantined facts are presented; context unchanged.
- **Failure / no-op**: No quarantined fact presents an empty page.

## Prototype

| Data                | Direction | Meaning                                                   |
| ------------------- | --------- | --------------------------------------------------------- |
| `Page size`         | Input     | Maximum number of facts presented                         |
| `Continuation`      | Input     | Optional point where the previous page ended              |
| `Quarantined facts` | Output    | Identity, type, reason, occurrences, times, replayed flag |
| `Next continuation` | Output    | Present only when more facts remain                       |
