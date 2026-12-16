# Implementation · `UC-02` `deliverEvent()`

<!-- prettier-ignore -->
> | [🏠️](../../../README.md) | [04 · Implementation](../../README.md) | [Specification](../../../01-requirements/03-use-case-details/deliverEvent/README.md) | [Analysis](../../../02-analysis/use-cases/deliverEvent/README.md) | [Design](../../../03-design/use-cases/deliverEvent/README.md) | **Implementation** |
> |---|---|---|---|---|---|

**Status**: ✅ Implemented · **Verification**: Real PostgreSQL in the integration suite; transports are recipes verified by typecheck.

## Code

| Element                    | Role                                                                | Location                                                                                                                                      |
| -------------------------- | ------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `createEventEngine`        | Composition root: `handle`, `process`, `processBatch`               | [`packages/events/src/engine/event-engine.ts`](../../../../../packages/events/src/engine/event-engine.ts)                                     |
| `EnvelopePipeline`         | Upcast, validate, claim, lock, strategy, handler in one transaction | [`packages/events/src/engine/envelope-pipeline.ts`](../../../../../packages/events/src/engine/envelope-pipeline.ts)                           |
| `InboundDispatcher`        | Maps outcomes to `DispatchResult`                                   | [`packages/events/src/engine/inbound-dispatcher.ts`](../../../../../packages/events/src/engine/inbound-dispatcher.ts)                         |
| `defineEvent`              | Event definition: schema, upcast, entity facts                      | [`packages/events/src/definition/define-event.ts`](../../../../../packages/events/src/definition/define-event.ts)                             |
| `IdempotentStrategy`       | Dedup by message identity                                           | [`packages/events/src/strategies/idempotent.strategy.ts`](../../../../../packages/events/src/strategies/idempotent.strategy.ts)               |
| `StateConvergenceStrategy` | Version-first recency, delete-wins tombstones                       | [`packages/events/src/strategies/state-convergence.strategy.ts`](../../../../../packages/events/src/strategies/state-convergence.strategy.ts) |
| `OrderedSequenceStrategy`  | Contiguous sequence per entity aspect                               | [`packages/events/src/strategies/ordered-sequence.strategy.ts`](../../../../../packages/events/src/strategies/ordered-sequence.strategy.ts)   |
| `EventStorage`             | Storage port bundle                                                 | [`packages/events/src/ports/storage.ts`](../../../../../packages/events/src/ports/storage.ts)                                                 |
| `createPostgresStorage`    | Durable storage with `pgTransactions` bridges                       | [`packages/postgres/src/storage.ts`](../../../../../packages/postgres/src/storage.ts)                                                         |
| Transport recipes          | Webhook, queue and log callers of `engine.process`                  | [`examples`](../../../../../examples)                                                                                                         |

## Tests

| Test                                                                                         | Covers                | Location                                                                                                                        |
| -------------------------------------------------------------------------------------------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `applies once; redelivery is duplicate`                                                      | BR-01                 | [`packages/events/tests/engine.spec.ts`](../../../../../packages/events/tests/engine.spec.ts)                                   |
| `version beats clock skew`                                                                   | BR-02, SR-03          | [`packages/events/tests/engine.spec.ts`](../../../../../packages/events/tests/engine.spec.ts)                                   |
| `same-ms delete vs upsert converges to deleted in both orders (delete-wins)`                 | BR-03                 | [`packages/events/tests/engine.spec.ts`](../../../../../packages/events/tests/engine.spec.ts)                                   |
| `skip decisions commit the inbox claim; handler errors roll it back`                         | SR-02                 | [`packages/events/tests/engine.spec.ts`](../../../../../packages/events/tests/engine.spec.ts)                                   |
| `multi-entity [a,b] and [b,a] concurrently both finish (canonical lock order)`               | SR-04                 | [`packages/events/tests/engine.spec.ts`](../../../../../packages/events/tests/engine.spec.ts)                                   |
| `tombstone at V blocks upsert/domain <= V; newer upsert resurrects by default`               | BR-03                 | [`packages/events/tests/state-strategy.spec.ts`](../../../../../packages/events/tests/state-strategy.spec.ts)                   |
| `isolates aspects of the same entity`                                                        | BR-08                 | [`packages/events/tests/ordered-strategy.spec.ts`](../../../../../packages/events/tests/ordered-strategy.spec.ts)               |
| `transactional additive consumer converges over all 24 permutations with injected faults`    | BR-01, BR-07          | [`packages/testing/tests/harness.spec.ts`](../../../../../packages/testing/tests/harness.spec.ts)                               |
| `versions beat skewed clocks and a delete is never resurrected by a stale upsert`            | BR-02, BR-03          | [`tests/chaos/crud-projection.chaos.spec.ts`](../../../../../tests/chaos/crud-projection.chaos.spec.ts)                         |
| `concurrent multi-entity locks [a,b] vs [b,a] across engines/pools: no deadlock, serialized` | SR-04 on real storage | [`tests/integration/postgres-stores.integration.spec.ts`](../../../../../tests/integration/postgres-stores.integration.spec.ts) |
