# Meridian > Implementation

<!-- prettier-ignore -->
> | [🏠️](../README.md) | [00 · Domain](../00-domain-model/README.md) | [01 · Requirements](../01-requirements/README.md) | [02 · Analysis](../02-analysis/README.md) | [03 · Design](../03-design/README.md) | **04 · Implementation** | [05 · Quality](../05-quality/README.md) |
> |---|---|---|---|---|---|---|

> **Current Workspace Baseline**: the repository implements **Meridian (`@meridian/*`) v0.3.0**: four packages (`core`, `events`, `postgres`, `testing`) under `packages/`, transport recipes under `examples/`, and architecture, chaos and integration suites under `tests/`.

| Page                                        | Contents                                                                    |
| ------------------------------------------- | --------------------------------------------------------------------------- |
| [Code map](code-map.md)                     | Package map, entrypoints, subpath exports, mechanism locations              |
| [Gaps & deviations](gaps-and-deviations.md) | `GD-01..` deliberate deviations, `GP-01..` gaps with Resolved / Open status |

## Use-case sheets

| Code                                                                               | Use case                   | Implementation                                   |
| ---------------------------------------------------------------------------------- | -------------------------- | ------------------------------------------------ |
| [`UC-01`](../01-requirements/03-use-case-details/publishEvent/README.md)           | `publishEvent()`           | [💻](use-cases/publishEvent/README.md)           |
| [`UC-02`](../01-requirements/03-use-case-details/deliverEvent/README.md)           | `deliverEvent()`           | [💻](use-cases/deliverEvent/README.md)           |
| [`UC-03`](../01-requirements/03-use-case-details/deferEvent/README.md)             | `deferEvent()`             | [💻](use-cases/deferEvent/README.md)             |
| [`UC-04`](../01-requirements/03-use-case-details/quarantineEvent/README.md)        | `quarantineEvent()`        | [💻](use-cases/quarantineEvent/README.md)        |
| [`UC-05`](../01-requirements/03-use-case-details/listQuarantinedEvents/README.md)  | `listQuarantinedEvents()`  | [💻](use-cases/listQuarantinedEvents/README.md)  |
| [`UC-06`](../01-requirements/03-use-case-details/replayQuarantinedEvent/README.md) | `replayQuarantinedEvent()` | [💻](use-cases/replayQuarantinedEvent/README.md) |
| [`UC-07`](../01-requirements/03-use-case-details/checkHealth/README.md)            | `checkHealth()`            | [💻](use-cases/checkHealth/README.md)            |
| [`UC-08`](../01-requirements/03-use-case-details/startEngine/README.md)            | `startEngine()`            | [💻](use-cases/startEngine/README.md)            |
| [`UC-09`](../01-requirements/03-use-case-details/stopEngine/README.md)             | `stopEngine()`             | [💻](use-cases/stopEngine/README.md)             |

## Verification commands

| Command                    | Scope                                                                    |
| -------------------------- | ------------------------------------------------------------------------ |
| `npm run build`            | All 4 `@meridian/*` packages, core first                                 |
| `npm run typecheck`        | Packages, tests and `examples/` recipes                                  |
| `npm test`                 | Vitest suites under `packages/*/tests` and `tests/architecture`          |
| `npm run test:chaos`       | Permutation chaos suites under `tests/chaos`                             |
| `npm run test:integration` | Live PostgreSQL suites under `tests/integration` (storage, outbox, wake) |
