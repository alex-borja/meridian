# Meridian > Use Case Details

<!-- prettier-ignore -->
> | [🏠️](../../README.md) | [01 · Requirements](../README.md) | [Actors & Use Cases](../01-actors-use-cases/README.md) | [Prioritization](../02-prioritization/README.md) | **Details** | [Structuring](../04-structuring/README.md) | [Supplementary](../05-supplementary-requirements/README.md) |
> |---|---|---|---|---|---|---|

| Code                                      | Function                                                       | Primary Actor                    | Package     | Business Rules                    |
| ----------------------------------------- | -------------------------------------------------------------- | -------------------------------- | ----------- | --------------------------------- |
| [UC-01](publishEvent/README.md)           | [`publishEvent()`](publishEvent/README.md)                     | Producer Application             | Publication | —                                 |
| [UC-02](deliverEvent/README.md)           | [`deliverEvent()`](deliverEvent/README.md)                     | Message Broker                   | Consumption | BR-01, BR-02, BR-03, BR-07, BR-08 |
| [UC-03](deferEvent/README.md)             | [`deferEvent()`](deferEvent/README.md)                         | Message Broker (via UC-02)       | Consumption | BR-04, BR-08                      |
| [UC-04](quarantineEvent/README.md)        | [`quarantineEvent()`](quarantineEvent/README.md)               | Message Broker (via UC-02/UC-03) | Consumption | BR-04, BR-05, BR-06               |
| [UC-05](listQuarantinedEvents/README.md)  | [`listQuarantinedEvents()`](listQuarantinedEvents/README.md)   | Operator                         | Operations  | BR-06                             |
| [UC-06](replayQuarantinedEvent/README.md) | [`replayQuarantinedEvent()`](replayQuarantinedEvent/README.md) | Operator                         | Operations  | BR-01, BR-02, BR-03, BR-06        |
| [UC-07](checkHealth/README.md)            | [`checkHealth()`](checkHealth/README.md)                       | Platform Monitor                 | Operations  | —                                 |
| [UC-08](startEngine/README.md)            | [`startEngine()`](startEngine/README.md)                       | Host Application                 | Lifecycle   | —                                 |
| [UC-09](stopEngine/README.md)             | [`stopEngine()`](stopEngine/README.md)                         | Host Application                 | Lifecycle   | —                                 |
