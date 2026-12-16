# Gaps and Deviations

<!-- prettier-ignore -->
> | [🏠️](../README.md) | [04 · Implementation](README.md) | [Code Map](code-map.md) | **Gaps & Deviations** |
> |---|---|---|---|

Every item below was checked against code or tests. Business rules (`BR-xx`) are not listed here.

## Deliberate Deviations

| ID      | Departure                                                                                                                                   | Evidence                                                                                                  |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `GD-01` | Entity positions are JavaScript safe integers (at most 2^53-1) so they round-trip through the durable storage.                              | [`packages/events/src/ports/positions.ts`](../../../packages/events/src/ports/positions.ts)               |
| `GD-02` | Deletion records are never pruned unless the operator opts in, trading storage for resurrection safety.                                     | [`packages/postgres/src/prune.ts`](../../../packages/postgres/src/prune.ts)                               |
| `GD-03` | Replay always dispatches with one attempt and never exhausts, so a replayed failure stays retryable instead of re-quarantining immediately. | [`packages/events/src/engine/dead-letter-api.ts`](../../../packages/events/src/engine/dead-letter-api.ts) |
| `GD-04` | Hook failures are logged and swallowed so observers cannot alter results or committed state.                                                | [`engine-dlq-lifecycle.spec.ts`](../../../packages/events/tests/engine-dlq-lifecycle.spec.ts)             |

## Gaps & Limitations

Status: **Resolved** items are verified in code and tests; **Open** items are follow-up work.

| ID      | Gap                                                                            | Status   | Evidence                                                                                                                            |
| ------- | ------------------------------------------------------------------------------ | -------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `GP-01` | Four-package split with an acyclic dependency graph.                           | Resolved | [`tests/architecture/dependency-graph.spec.ts`](../../../tests/architecture/dependency-graph.spec.ts)                               |
| `GP-02` | Shared storage conformance suite, run against memory and live storage.         | Resolved | [`tests/integration/postgres-conformance.integration.spec.ts`](../../../tests/integration/postgres-conformance.integration.spec.ts) |
| `GP-03` | Prisma, Drizzle and Kysely share one domain transaction with Meridian storage. | Resolved | [`tests/integration/postgres-bridges.integration.spec.ts`](../../../tests/integration/postgres-bridges.integration.spec.ts)         |
| `GP-04` | Only PostgreSQL has a durable storage implementation.                          | Open     | [`packages/postgres/src/index.ts`](../../../packages/postgres/src/index.ts)                                                         |
| `GP-05` | Transports are recipes only; none is published as a package.                   | Open     | [`examples`](../../../examples)                                                                                                     |
