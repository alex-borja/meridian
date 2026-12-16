# Meridian > Structuring

<!-- prettier-ignore -->
> | [🏠️](../../README.md) | [01 · Requirements](../README.md) | [Actors & Use Cases](../01-actors-use-cases/README.md) | [Prioritization](../02-prioritization/README.md) | [Details](../03-use-case-details/README.md) | **Structuring** | [Supplementary](../05-supplementary-requirements/README.md) |
> |---|---|---|---|---|---|---|

![Use case packages](use-case-packages.svg) · Source: [use-case-packages.puml](use-case-packages.puml)

## Packages

| Package     | Use Cases                                                                                                                                                                                | Purpose                                |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| Publication | [UC-01](../03-use-case-details/publishEvent/README.md)                                                                                                                                   | Make facts available to other services |
| Consumption | [UC-02](../03-use-case-details/deliverEvent/README.md), [UC-03](../03-use-case-details/deferEvent/README.md), [UC-04](../03-use-case-details/quarantineEvent/README.md)                  | Judge and settle delivered facts       |
| Operations  | [UC-05](../03-use-case-details/listQuarantinedEvents/README.md), [UC-06](../03-use-case-details/replayQuarantinedEvent/README.md), [UC-07](../03-use-case-details/checkHealth/README.md) | Observe, review and recover            |
| Lifecycle   | [UC-08](../03-use-case-details/startEngine/README.md), [UC-09](../03-use-case-details/stopEngine/README.md)                                                                              | Start and stop the engine              |

## Relations

| Relation      | From                                                             | To                                                     | Condition                                             |
| ------------- | ---------------------------------------------------------------- | ------------------------------------------------------ | ----------------------------------------------------- |
| `<<extend>>`  | [UC-03](../03-use-case-details/deferEvent/README.md)             | [UC-02](../03-use-case-details/deliverEvent/README.md) | prerequisite entity or preceding ordered step missing |
| `<<extend>>`  | [UC-04](../03-use-case-details/quarantineEvent/README.md)        | [UC-02](../03-use-case-details/deliverEvent/README.md) | invalid content or delivery attempts exhausted        |
| `<<extend>>`  | [UC-04](../03-use-case-details/quarantineEvent/README.md)        | [UC-03](../03-use-case-details/deferEvent/README.md)   | waiting limit reached                                 |
| `<<include>>` | [UC-06](../03-use-case-details/replayQuarantinedEvent/README.md) | [UC-02](../03-use-case-details/deliverEvent/README.md) | always (re-evaluation of each replayed fact)          |
