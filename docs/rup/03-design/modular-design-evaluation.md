# Modular Design Evaluation

<!-- prettier-ignore -->
> | [🏠️](../README.md) | [03 · Design](README.md) | **Modular Evaluation** | [Project Configuration](project-configuration.md) |
> |---|---|---|---|

## 1. Implemented Baseline (Measured on `packages/*/src`)

Measured on the `@meridian/*` v0.3.0 workspace (4 packages):

| Module               | Files | Lines | Test lines | Largest unit (lines)                 |
| -------------------- | ----- | ----- | ---------- | ------------------------------------ |
| `@meridian/core`     | 10    | 661   | 534        | `runtime/hybrid-trigger-loop.ts` 254 |
| `@meridian/events`   | 47    | 3,446 | 1,570      | `outbox/relay.ts` 230                |
| `@meridian/postgres` | 12    | 1,882 | 55         | `stores.ts` 578                      |
| `@meridian/testing`  | 7     | 2,091 | 276        | `conformance/cases.ts` 1100          |

Package-level tests are complemented by `tests/architecture`, `tests/chaos` and `tests/integration` at the repository root.

## 2. Coupling & Dependency Direction

| Module               | Fan-out (workspace deps) | Direction                                                    |
| -------------------- | ------------------------ | ------------------------------------------------------------ |
| `@meridian/core`     | 0                        | Foundation: config, errors, logging, telemetry, trigger loop |
| `@meridian/events`   | 1 (`core`)               | Ports, engine, strategies, in-memory storage, outbox         |
| `@meridian/postgres` | 2 (`core`, `events`)     | Durable implementation of the `events` storage ports         |
| `@meridian/testing`  | 2 (`core`, `events`)     | Convergence harness and storage conformance suite            |

`tests/architecture/dependency-graph.spec.ts` fails the build on any other workspace edge and on infrastructure imports (database drivers, ORMs, validators, transport clients, host frameworks) inside `core` and `events`. Storage ports live in `events`, so the engine never depends on a driver.

## 3. Cohesion

| Module               | Single responsibility                                                                       |
| -------------------- | ------------------------------------------------------------------------------------------- |
| `@meridian/core`     | Configuration loading, logging, telemetry, errors, hybrid trigger loop                      |
| `@meridian/events`   | Event definitions, consistency strategies, delivery engine, deferrals, dead letters, outbox |
| `@meridian/postgres` | Relational storage, transaction bridges, migrations, wake notifier, pruning                 |
| `@meridian/testing`  | Chaos permutation harness and the storage conformance cases                                 |

## 4. Hierarchy & OO Principles

| Aspect                       | Observation                                                                                                                                                                                               |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Composition over inheritance | `createEventEngine` composes `EnvelopePipeline`, `InboundDispatcher`, `DeferralCoordinator`, `DeferralDrainer` and `DeadLetterWriter` through `EventStorage`; the only inheritance is the error hierarchy |
| Strategy                     | `ConsistencyStrategy` has three interchangeable implementations selected per event definition                                                                                                             |
| Dependency inversion         | Engine and relay depend on ports (`EventStorage`, `OutboxStore`, `WakeNotifier`); Postgres supplies the implementations                                                                                   |
| Interface segregation        | The relay needs only `claim` + `settle`; the outbox writer needs only `append`                                                                                                                            |
| Single responsibility        | One module per concern in `packages/events/src/engine` (each under 225 lines)                                                                                                                             |
