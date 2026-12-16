# @meridian/postgres

PostgreSQL storage for `@meridian/events`. Handler domain writes and Meridian's inbox, watermark,
tombstone, lock and fulfillment statements commit in **one transaction**, whether you use raw `pg`,
Prisma, Drizzle or Kysely. Part of [Meridian](https://github.com/meridian-toolkit/meridian) (0.3.0).

```sh
npm i @meridian/postgres @meridian/events pg
```

## Schema

```ts
import { ensureSchema, exportMigrations } from "@meridian/postgres";

await ensureSchema(pool, { schema: "public", tablePrefix: "meridian_" }); // idempotent, advisory-locked
const migrations = exportMigrations({ schema: "public" }); // [{ version, name, up }] for your own tool
```

Migrations are forward-only and additive (expand and contract).

## Raw `pg`

```ts
import { createPostgresStorage } from "@meridian/postgres";

const storage = createPostgresStorage({ pool }); // ctx.tx is { client, executor }
const engine = createEventEngine({ consumerId: "billing", storage });
engine.handle(orderPaid, async (p, ctx) => {
  await ctx.tx.client.query("INSERT INTO invoices ...", [p.id]);
});
```

`pool` is always required: deferral and dead-letter writes run as their own autocommit statements.

## ORM bridges (optional subpaths, no runtime import of the ORM)

```ts
// Prisma 5+ (any generated client, incl. Prisma 7 driver adapters)
import { prismaTransactions } from "@meridian/postgres/prisma";
const storage = createPostgresStorage({
  pool,
  transactions: prismaTransactions(prisma, { isolationLevel: "ReadCommitted", timeout: 10_000 }),
}); // ctx.tx.order.create(...)

// Drizzle (node-postgres or postgres-js): pass Drizzle's `sql` tag
import { sql } from "drizzle-orm";
import { drizzleTransactions } from "@meridian/postgres/drizzle";
createPostgresStorage({ pool, transactions: drizzleTransactions(db, { sql }) }); // ctx.tx.insert(...)

// Kysely
import { kyselyTransactions } from "@meridian/postgres/kysely";
createPostgresStorage({ pool, transactions: kyselyTransactions(db) }); // ctx.tx.insertInto(...)
```

The ORM transaction handle is `ctx.tx`. A handler that throws rolls back the domain write and the
inbox claim together. Each bridge implements `PostgresTransactionBridge<TTx>`; write your own for
another client by exposing `withTransaction(fn)` plus a `$1..$n` `SqlExecutor` over the same tx.
The Prisma executor picks `$queryRawUnsafe` for row-returning statements (SELECT/WITH/RETURNING)
and `$executeRawUnsafe` otherwise, so it can report affected-row counts.

## Wakeups

```ts
import { PostgresListenNotifyWakeNotifier } from "@meridian/postgres";
createPostgresStorage({ pool, notifier: new PostgresListenNotifyWakeNotifier({ pool }) });
```

`LISTEN/NOTIFY` on hashed channel names, with reconnect and re-LISTEN. Notifications only
speed things up: polling stays the source of truth.

## Retention

```ts
import { pruneOperationalTables } from "@meridian/postgres";

const day = 86_400_000;
await pruneOperationalTables(pool, {
  tables: storage.tables, // or schema / tablePrefix
  olderThan: {
    inboxMs: 30 * day,
    deadLettersMs: 30 * day,
    deferralsMs: 7 * day,
    fulfillmentsMs: 7 * day,
  },
  // includeUnreplayedDeadLetters: true,       // default: only replayed dead letters
  // pruneTombstones: { olderThanMs: 365 * day }, // default: tombstones are NEVER pruned
});
```

- Each table has its own TTL. A table with no TTL is skipped. Watermarks are never pruned.
- Rows are deleted in batches (`batchSize`, default 1000) using `ctid`, `LIMIT` and `SKIP LOCKED`,
  so locks stay short.
- Deferrals: only `DEAD` rows are pruned (completed deferrals are already deleted).
- Fulfillments are kept while a `PARKED` deferral still waits on the key.
- The inbox TTL must exceed your broker's longest redelivery window, and the fulfillment TTL must
  exceed the gap between a fulfill and a later `deferUntil` on the same key.
- Pruning a tombstone lets a late out-of-order upsert bring a deleted entity back. That is why
  tombstones are pruned only when you opt in.

## Leases and locks

Claimed deferrals hold a lease (`deferral.leaseMs`, default 30 s) with no heartbeat. Keep
handlers shorter than the lease. An expired lease is reclaimed, and the stale token is rejected
on completion. Multi-entity events take transaction-scoped advisory locks in ascending lock-hash
order, so they cannot deadlock.

License: MIT
