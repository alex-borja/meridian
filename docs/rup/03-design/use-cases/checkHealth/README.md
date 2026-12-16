# Design · `UC-07` `checkHealth()`

<!-- prettier-ignore -->
> | [🏠️](../../../README.md) | [03 · Design](../../README.md) | [Use Cases](../README.md) | [Specification](../../../01-requirements/03-use-case-details/checkHealth/README.md) | [Analysis](../../../02-analysis/use-cases/checkHealth/README.md) | **Design** | [Implementation](../../../04-implementation/use-cases/checkHealth/README.md) |
> |---|---|---|---|---|---|---|

![Sequence](sequence.svg) · Source: [sequence.puml](sequence.puml)

## Participants

| Design Class              | Analysis Class       | Module             |
| ------------------------- | -------------------- | ------------------ |
| `EventEngine.health`      | `HealthBoundary`     | `@meridian/events` |
| `EventEngine.health`      | `CheckHealthControl` | `@meridian/events` |
| `HybridTriggerLoop.state` | `CheckHealthControl` | `@meridian/core`   |

## Contracts

| Interface / Event      | Input | Output                      | Errors (`01` -> `03`) |
| ---------------------- | ----- | --------------------------- | --------------------- |
| `EventEngine.health()` | —     | `EngineHealth` `{status: ok | degraded              | stopped, drainer: LoopState, lastError?: {message, at}}` | [engine not started or already stopped] -> `stopped`; [drainer in `backoff`] -> `degraded` |

## Data Touched

| Table / Store | Operation              |
| ------------- | ---------------------- |
| —             | none (in-memory state) |

## Design Decisions

Health is a synchronous snapshot; it never touches storage (`DEC-08`).
