# Meridian > Prioritization

<!-- prettier-ignore -->
> | [🏠️](../../README.md) | [01 · Requirements](../README.md) | [Actors & Use Cases](../01-actors-use-cases/README.md) | **Prioritization** | [Details](../03-use-case-details/README.md) | [Structuring](../04-structuring/README.md) | [Supplementary](../05-supplementary-requirements/README.md) |
> |---|---|---|---|---|---|---|

## Criteria

| Criterion          | Weight | Meaning (1–5)                |
| ------------------ | ------ | ---------------------------- |
| Business value     | 40%    | Value to external actors     |
| Architectural risk | 30%    | Uncertainty to retire early  |
| Dependency         | 20%    | Other use cases that need it |
| Ease               | 10%    | Inverse of build effort      |

## Ranking

| Rank | Code                                                             | Function                                                                              | Value | Risk | Dep. | Ease | Score | Iteration |
| ---- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------- | ----- | ---- | ---- | ---- | ----- | --------- |
| 1    | [UC-02](../03-use-case-details/deliverEvent/README.md)           | [`deliverEvent()`](../03-use-case-details/deliverEvent/README.md)                     | 5     | 5    | 5    | 2    | 4.7   | I1        |
| 2    | [UC-01](../03-use-case-details/publishEvent/README.md)           | [`publishEvent()`](../03-use-case-details/publishEvent/README.md)                     | 5     | 4    | 5    | 3    | 4.5   | I1        |
| 3    | [UC-08](../03-use-case-details/startEngine/README.md)            | [`startEngine()`](../03-use-case-details/startEngine/README.md)                       | 4     | 3    | 5    | 4    | 3.9   | I1        |
| 4    | [UC-03](../03-use-case-details/deferEvent/README.md)             | [`deferEvent()`](../03-use-case-details/deferEvent/README.md)                         | 4     | 4    | 3    | 2    | 3.6   | I2        |
| 5    | [UC-09](../03-use-case-details/stopEngine/README.md)             | [`stopEngine()`](../03-use-case-details/stopEngine/README.md)                         | 4     | 3    | 3    | 4    | 3.5   | I1        |
| 6    | [UC-04](../03-use-case-details/quarantineEvent/README.md)        | [`quarantineEvent()`](../03-use-case-details/quarantineEvent/README.md)               | 4     | 3    | 3    | 3    | 3.4   | I2        |
| 7    | [UC-06](../03-use-case-details/replayQuarantinedEvent/README.md) | [`replayQuarantinedEvent()`](../03-use-case-details/replayQuarantinedEvent/README.md) | 3     | 3    | 2    | 3    | 2.8   | I3        |
| 8    | [UC-05](../03-use-case-details/listQuarantinedEvents/README.md)  | [`listQuarantinedEvents()`](../03-use-case-details/listQuarantinedEvents/README.md)   | 3     | 2    | 2    | 4    | 2.6   | I3        |
| 9    | [UC-07](../03-use-case-details/checkHealth/README.md)            | [`checkHealth()`](../03-use-case-details/checkHealth/README.md)                       | 3     | 2    | 1    | 5    | 2.5   | I3        |

## Iteration Build Order

| Iteration | Use Cases                                                                                                                                                                                                                   | Outcome                                               |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| I1        | [UC-02](../03-use-case-details/deliverEvent/README.md), [UC-01](../03-use-case-details/publishEvent/README.md), [UC-08](../03-use-case-details/startEngine/README.md), [UC-09](../03-use-case-details/stopEngine/README.md) | Facts flow end to end; engine can start and stop      |
| I2        | [UC-03](../03-use-case-details/deferEvent/README.md), [UC-04](../03-use-case-details/quarantineEvent/README.md)                                                                                                             | Out-of-order facts wait; unusable facts are set aside |
| I3        | [UC-06](../03-use-case-details/replayQuarantinedEvent/README.md), [UC-05](../03-use-case-details/listQuarantinedEvents/README.md), [UC-07](../03-use-case-details/checkHealth/README.md)                                    | Operators and monitors can observe and recover        |
