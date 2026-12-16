# @meridian/testing

Zero-infrastructure chaos tests for Meridian consumers, plus a storage conformance suite (TCK).

Part of [Meridian](https://github.com/meridian-toolkit/meridian). Work in progress (0.3.0).

## `assertConverges`

Delivers your events in every order (or in seeded random orders). It injects duplicate
deliveries, crashes after the handler but before commit (so the broker redelivers), and
deferral drains between deliveries. It then drains to quiescence and checks that every run
ends in the same state as the baseline (the events in the order given).

```ts
import { assertConverges } from "@meridian/testing";

it("ledger converges under any order, duplicates and crashes", async () => {
  await assertConverges({
    engineFactory: ({ createEngine }) => {
      const balances = new Map<string, number>();
      const engine = createEngine().handle(ledgerDelta, (p, ctx) =>
        ctx.tx.onCommit(() => balances.set(p.account, (balances.get(p.account) ?? 0) + p.cents)),
      );
      return { engine, balances };
    },
    events: [d1, d2, d3, d4],
    mode: "exhaustive", // 4! = 24 runs; "seeded" for larger sets
    snapshot: ({ balances }) => balances,
  });
});
```

- `createEngine(options?)` gives you an in-memory engine with a virtual clock and fault
  injection already wired. For a custom engine, use `chaos.wrapStorage(storage)` and `chaos.now`.
- `mode: "exhaustive"` runs all `n!` orders, up to `maxPermutations` (default 5040). Its
  default seed is fixed (`0x5eed`). `mode: "seeded"` runs `runs` shuffles (default 200), seeded
  from `seed`, or from `MERIDIAN_CHAOS_SEED`, or at random.
- `faults: { duplicates, crashes, drains, concurrency }` takes probabilities plus a number of
  deliveries in flight at once. `faults: false` gives pure reordering.
- A run fails with a `ConvergenceError` of one of three kinds:
  - `diverged`: the final state differs from the baseline.
  - `stuck`: deferrals are still PARKED and nothing will ever fulfill them. Set
    `allowParked: true` if this is intended.
  - `step_limit`: the run went over `maxSteps` (a livelock).

  The message gives the seed, the exact delivery sequence, a line diff, and the baseline and
  diverging snapshots. To replay just the failing run, use `{ ...options, ...error.reproduce }`.

## `runStorageConformanceSuite`

Checks that a storage behaves exactly like `InMemoryStorage` and `PostgresStorage`, so it can
replace either one (LSP). It covers inbox, watermarks, tombstones, locks, deferrals, dead
letters and the outbox.

```ts
import { describe, it } from "vitest";
import { runStorageConformanceSuite } from "@meridian/testing";

runStorageConformanceSuite(
  ({ clock }) => {
    const storage = createPostgresStorage({ pool, now: clock.now });
    return { storage, outbox: storage.outbox };
  },
  { name: "PostgresStorage", describe, it },
);
```

Each case gets its own `consumerId` and `stream`, so subjects can share one database. Pass
`{ outbox: false }` if your storage has no outbox. To use another test runner, iterate over
`storageConformanceCases(factory)`.

License: MIT
