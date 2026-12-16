# Meridian

**Consumer-side convergence for messy, at-least-once event streams.** Your webhook, SQS queue,
Kafka topic or RabbitMQ queue will deliver duplicates, late arrivals, deletes before creates and
children before parents. Meridian is a library you call from the consumer you already have,
`engine.process(envelope)`. It makes the resulting state **converge to the same answer whatever
the order**, and it writes its inbox, watermarks, deferrals and your handler's writes in **one
database transaction**.

It is not a broker wrapper, a job queue or a framework. Keep your transport; add convergence.

- **Dedup + ordering per event contract:** `idempotent` (messageId), `state` (newest version
  wins, deletes win ties, tombstones), `ordered` (contiguous sequence per entity aspect).
- **Durable deferrals:** `ctx.deferUntil("customer:42")` parks the raw event; `ctx.fulfill(...)`
  wakes it on commit. A lease-fenced drainer replays it.
- **Deduplicated dead-letter queue** with list / replay / replayBatch.
- **Opt-in transactional outbox** that hands batches to _your_ `deliverBatch` function.
- **Chaos testing with no infrastructure:** `assertConverges()` replays your events in every
  order, with duplicates and crashes injected.

## Install

Not yet on npm (the `@meridian` scope is unclaimed; see [CONTRIBUTING](CONTRIBUTING.md#publishing)).
Until then, build from this repository (`npm install && npm run build`) and depend on the
workspace packages. Once published:

```bash
npm i @meridian/events @meridian/postgres pg   # + zod (or any Standard Schema library)
npm i -D @meridian/testing
```

## Drop-in (Postgres)

```ts
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
await ensureSchema(pool); // idempotent; or feed exportMigrations() to your own tool

const userChanged = defineEvent({
  type: "user.changed",
  mode: "state", // newest version wins; delete-before-create handled
  schema: z.object({ id: z.string(), email: z.string(), version: z.number() }),
  entity: (p) => ({ type: "user", id: p.id }),
  version: (p) => p.version,
});

const engine = createEventEngine({
  consumerId: "billing",
  storage: createPostgresStorage({ pool }),
}).handle(userChanged, async (p, ctx) => {
  await ctx.tx.client.query("INSERT INTO users ... ON CONFLICT ...", [p.id, p.email]); // same tx
});
await engine.start(); // deferral drainer

// Inside ANY transport callback (webhook, SQS, Kafka, RabbitMQ, NestJS...):
const { status } = await engine.process(envelope); // { messageId, type, payload, occurredAt? }
if (status === "retryable_error") throw new Error("nack: redeliver"); // "rejected": ack + alert; rest: ack
```

Prisma, Drizzle and Kysely bridges make `ctx.tx` your ORM transaction. See
[`@meridian/postgres`](packages/postgres/README.md). For tests and prototypes, use
`createInMemoryStorage()` from `@meridian/events`.

## Prove it converges (no Docker)

```ts
it("ledger converges under every order, duplicates and crashes", async () => {
  await assertConverges({
    engineFactory: ({ createEngine }) => {
      const balances = new Map<string, number>();
      const engine = createEngine().handle(ledgerDelta, (p, ctx) =>
        ctx.tx.onCommit(() => balances.set(p.account, (balances.get(p.account) ?? 0) + p.cents)),
      );
      return { engine, balances };
    },
    events: deltas, // 4 events -> 4! = 24 orders, each with injected faults
    mode: "exhaustive",
    snapshot: ({ balances }) => balances,
  });
});
```

A failure throws `ConvergenceError` (`diverged`, `stuck` or `step_limit`) with the seed, the exact
delivery sequence and a diff; spread `error.reproduce` into the options to replay that one run.

## Optional: `@meridian/core` config

```ts
const config = await loadConfig({
  source: envSource({ env: process.env, prefix: "BILLING_" }), // prefix stripped
  schema: z.object({ DATABASE_URL: z.string().url(), CONCURRENCY: z.coerce.number().default(8) }),
}); // deep-frozen; validation errors never echo secret values
```

You do not need `@meridian/core` to use the engine. It holds small, dependency-free utilities:
Standard Schema config loading, `HybridTriggerLoop`, typed errors, `Logger`, `TelemetrySink`.

## Packages

| Package                                             | What it is                                                                                        | Runtime deps                                                          |
| :-------------------------------------------------- | :------------------------------------------------------------------------------------------------ | :-------------------------------------------------------------------- |
| [`@meridian/core`](packages/core/README.md)         | Config loading (Standard Schema v1), `HybridTriggerLoop`, errors, logger and telemetry interfaces | none                                                                  |
| [`@meridian/events`](packages/events/README.md)     | `defineEvent`, `createEventEngine`, strategies, deferrals, DLQ, in-memory storage, `./outbox`     | `@meridian/core`                                                      |
| [`@meridian/postgres`](packages/postgres/README.md) | PostgreSQL storage, migrations, LISTEN/NOTIFY wake-ups, pruning, outbox store, ORM bridges        | `@meridian/core`, `@meridian/events`; peer `pg` (ORMs optional peers) |
| [`@meridian/testing`](packages/testing/README.md)   | `assertConverges` chaos harness, storage conformance suite (TCK)                                  | `@meridian/core`, `@meridian/events` (install as a devDependency)     |

Transport recipes live in [`examples/`](examples/README.md). They are copy-paste code that uses
native SDKs, not packages: Fastify webhook with signature verification, Lambda + SQS partial batch
failures, KafkaJS, RabbitMQ (`amqplib`), `@resilientmq/core`, and NestJS + Prisma.

## When NOT to use Meridian

- **Your stream is already ordered and exactly-once enough.** For example, a single-partition
  consumer that tolerates replays with a plain `ON CONFLICT DO NOTHING`. Meridian would be
  overhead.
- **You need a job queue or a workflow engine.** Use `pg-boss`, Graphile Worker, BullMQ or
  Temporal. Meridian has no scheduling, cron or long-running workflow state.
- **You want to abstract away your broker.** Meridian deliberately ships no broker adapters. You
  keep `kafkajs` / `amqplib` / the AWS SDK and their semantics.
- **Your state is not in PostgreSQL** (or another store for which you will write and TCK-verify a
  storage). The atomic guarantee needs the inbox and your domain writes in the same transaction.
  Only Postgres ships.
- **You need cross-entity ordering or global sagas.** Convergence is per entity (and per aspect for
  `ordered`). Coordinating across entities is your domain's job, helped by deferrals.
- **You need production maturity guarantees today.** This is 0.3.0, a pre-1.0 clean rewrite. APIs
  may change.

## Development

```bash
npm install
npm run build && npm run typecheck && npm test   # unit tests (vitest)
npm run test:arch                                # dependency DAG + forbidden-import rules
npm run test:chaos                               # convergence suites (build first)
npm run test:integration                         # live Postgres 16 via docker-compose.test.yaml (port 55432)
docker compose -f docker-compose.test.yaml down -v
```

Integration tests read `MERIDIAN_TEST_PG_URL`. Requires Node >= 20.19.

## Project docs

- [Architecture documentation (RUP)](docs/rup/README.md)
- [CONTRIBUTING](CONTRIBUTING.md) · [SECURITY](SECURITY.md) · [CHANGELOG](CHANGELOG.md)

Repository: <https://github.com/meridian-toolkit/meridian>. MIT licensed; see [LICENSE](LICENSE).
