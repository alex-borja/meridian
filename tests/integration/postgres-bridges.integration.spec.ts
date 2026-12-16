import { NonRetryableError } from "@meridian/core";
import { createEventEngine, defineEvent, type EventEnvelope } from "@meridian/events";
import {
    createPostgresStorage,
    pruneOperationalTables,
    type PgTransaction,
    type PostgresStorage,
    type PostgresTransactionBridge,
} from "@meridian/postgres";
import { drizzleTransactions } from "@meridian/postgres/drizzle";
import { kyselyTransactions } from "@meridian/postgres/kysely";
import { prismaTransactions } from "@meridian/postgres/prisma";
import { PrismaPg } from "@prisma/adapter-pg";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Kysely, PostgresDialect } from "kysely";
import type { Pool } from "pg";
import { createOutboxWriter } from "@meridian/events/outbox";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PrismaClient } from "./prisma/generated/client.js";
import {
    consumer,
    newPool,
    objectSchema,
    PG_URL,
    pgReachable,
    prepareSchema,
    SCHEMA,
} from "./postgres-helpers.js";

const reachable = await pgReachable();
const PROBE = "public.meridian_it_probe";

const env = (type: string, messageId: string, payload: unknown): EventEnvelope => ({
    messageId,
    type,
    payload,
});

type User = { id: string; op?: "upsert" | "delete"; at: number; fail?: boolean };
const userEvent = defineEvent({
    type: "user.changed",
    mode: "state",
    schema: objectSchema<User>(),
    entity: (p) => ({ type: "user", id: p.id }),
    occurredAt: (p) => p.at,
    operation: (p) => p.op ?? "upsert",
});
type Doc = { id: string; needs?: string; provides?: string; fail?: boolean };
const docEvent = defineEvent({ type: "doc", mode: "idempotent", schema: objectSchema<Doc>() });

interface KyselyDb {
    meridian_it_probe: { consumer: string; id: string; name: string };
}

describe.skipIf(!reachable)("@meridian/postgres ORM bridges + retention (live Postgres 16)", () => {
    let pool: Pool;
    let prisma: PrismaClient;
    let kysely: Kysely<KyselyDb>;

    beforeAll(async () => {
        pool = newPool();
        await pool.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
        await prepareSchema(pool);
        await pool.query(
            `CREATE TABLE IF NOT EXISTS ${PROBE} (consumer text NOT NULL, id text NOT NULL, name text NOT NULL, PRIMARY KEY (consumer, id))`,
        );
        prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: PG_URL }) });
        kysely = new Kysely<KyselyDb>({ dialect: new PostgresDialect({ pool: newPool(4) }) });
    });
    afterAll(async () => {
        await prisma?.$disconnect();
        await kysely?.destroy();
        await pool?.end();
    });

    const probes = async (c: string): Promise<string[]> =>
        (
            await pool.query<{ id: string }>(
                `SELECT id FROM ${PROBE} WHERE consumer = $1 ORDER BY id`,
                [c],
            )
        ).rows.map((r) => r.id);
    const count = async (
        storage: Pick<PostgresStorage<unknown>, "tables">,
        table: "inbox" | "watermarks",
        c: string,
    ) =>
        (
            await pool.query(
                `SELECT 1 FROM ${storage.tables.table(table)} WHERE consumer_id = $1`,
                [c],
            )
        ).rowCount;

    const tombstones = async (c: string) =>
        (
            await pool.query(`SELECT 1 FROM ${SCHEMA}.meridian_tombstones WHERE consumer_id = $1`, [
                c,
            ])
        ).rowCount;

    /** Same scenario for every bridge: rollback, commit, redelivery, defer/fulfill, locks. */
    async function atomicity<TTx>(
        bridge: PostgresTransactionBridge<TTx>,
        insert: (tx: TTx, c: string, id: string) => Promise<unknown>,
    ): Promise<void> {
        const storage = createPostgresStorage({ pool, schema: SCHEMA, transactions: bridge });
        const c = consumer();
        const engine = createEventEngine<TTx>({
            consumerId: c,
            storage,
            outbox: createOutboxWriter<TTx>({ store: storage.outbox, stream: c }),
            deferral: { levelIntervalMs: 60_000 },
        });
        const outboxCount = async () =>
            (
                await pool.query(
                    `SELECT 1 FROM ${storage.tables.table("outbox")} WHERE stream = $1`,
                    [c],
                )
            ).rowCount;
        engine.handle(userEvent, async (p, ctx) => {
            await insert(ctx.tx, c, p.id);
            await ctx.publish({
                type: "user.synced",
                payload: p,
                messageId: `out-${p.id}-${p.at}`,
            });
            if (p.fail) throw new NonRetryableError("boom after domain write");
        });
        engine.handle(docEvent, async (p, ctx) => {
            await insert(ctx.tx, c, p.id);
            if (p.needs && !(await storage.deferrals.isFulfilled(c, `doc:${p.needs}`)))
                ctx.deferUntil(`doc:${p.needs}`, "parent missing");
            if (p.provides) ctx.fulfill(`doc:${p.provides}`);
        });

        // Rollback: the domain row, inbox claim and watermark all vanish together.
        await engine.process(env("user.changed", "m-fail", { id: "u1", at: 1, fail: true }));
        expect(await probes(c)).toEqual([]);
        expect(await count(storage, "inbox", c)).toBe(0);
        expect(await count(storage, "watermarks", c)).toBe(0);
        expect(await outboxCount()).toBe(0);

        // Commit: domain row + inbox claim + watermark present; redelivery is a no-op.
        expect(
            await engine.process(env("user.changed", "m-ok", { id: "u1", at: 2 })),
        ).toMatchObject({ status: "applied" });
        expect(await probes(c)).toEqual(["u1"]);
        expect(await count(storage, "inbox", c)).toBe(1);
        expect(await count(storage, "watermarks", c)).toBe(1);
        expect(
            (await engine.process(env("user.changed", "m-ok", { id: "u1", at: 2 }))).status,
        ).not.toBe("applied");
        expect(await probes(c)).toEqual(["u1"]);
        // ctx.publish wrote the outbox row through the ORM tx (once, despite the redelivery).
        expect(await outboxCount()).toBe(1);

        // Defer rolls back the domain write; fulfill (inside the ORM tx) wakes it.
        expect(
            await engine.process(env("doc", "child", { id: "child", needs: "parent" })),
        ).toMatchObject({ status: "deferred", waitingFor: "doc:parent" });
        expect(await probes(c)).toEqual(["u1"]);
        await engine.process(env("doc", "parent", { id: "parent", provides: "parent" }));
        expect(await storage.deferrals.isFulfilled(c, "doc:parent")).toBe(true);
        await engine.drainOnce();
        expect(await probes(c)).toEqual(["child", "parent", "u1"]);

        // Advisory locks through the bridge executor, reversed orders, concurrently.
        const keys = Array.from({ length: 12 }, (_, i) => `k${i}`);
        await Promise.all(
            Array.from({ length: 6 }, (_, i) =>
                bridge.withTransaction((tx) =>
                    storage.locks.lockAll(tx, i % 2 ? keys : [...keys].reverse()),
                ),
            ),
        );
    }

    it("Prisma bridge: one $transaction covers ctx.tx.probe.create and Meridian tables", async () => {
        await atomicity(prismaTransactions(prisma), (tx, c, id) =>
            tx.probe.create({ data: { consumer: c, id, name: "prisma" } }),
        );
    });

    it("Drizzle bridge (node-postgres): atomic domain write + Meridian tables", async () => {
        const db = drizzle(newPool(4));
        try {
            await atomicity(drizzleTransactions(db, { sql }), (tx, c, id) =>
                tx.execute(
                    sql`INSERT INTO public.meridian_it_probe VALUES (${c}, ${id}, 'drizzle')`,
                ),
            );
        } finally {
            await db.$client.end();
        }
    });

    it("Kysely bridge: atomic domain write + Meridian tables", async () => {
        await atomicity(kyselyTransactions(kysely), (tx, c, id) =>
            tx
                .insertInto("meridian_it_probe")
                .values({ consumer: c, id, name: "kysely" })
                .execute(),
        );
    });

    it("lockAll locks distinct hashes in hash order (duplicates/empty ok, no deadlock)", async () => {
        const storage = createPostgresStorage({ pool, schema: SCHEMA });
        await storage.transactions.withTransaction((tx) => storage.locks.lockAll(tx, []));
        const keys = Array.from({ length: 30 }, (_, i) => `node:${i}`);
        await Promise.all(
            Array.from({ length: 8 }, (_, i) =>
                storage.transactions.withTransaction(async (tx: PgTransaction) => {
                    await storage.locks.lockAll(
                        tx,
                        i % 2 ? [...keys, ...keys] : [...keys].reverse(),
                    );
                    const held = await tx.client.query<{ n: number }>(
                        "SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND pid = pg_backend_pid()",
                    );
                    expect(held.rows[0]?.n).toBe(30);
                }),
            ),
        );
    });

    describe("pruneOperationalTables", () => {
        it("prunes each table by its own TTL; tombstones only when opted in; fulfillments kept while PARKED waits", async () => {
            const storage = createPostgresStorage({ pool, schema: SCHEMA });
            const t = storage.tables;
            const c = consumer();
            const engine = createEventEngine<PgTransaction>({
                consumerId: c,
                storage,
                deferral: { levelIntervalMs: 60_000 },
            });
            engine.handle(userEvent, async () => undefined);
            engine.handle(docEvent, async (p, ctx) => {
                if (p.fail) throw new NonRetryableError("poison");
                if (p.needs) ctx.deferUntil(`doc:${p.needs}`, "waiting");
                if (p.provides) ctx.fulfill(`doc:${p.provides}`);
            });
            await engine.process(env("doc", "parked", { id: "parked", needs: "parent" }));
            await engine.process(env("doc", "dead", { id: "dead", needs: "never" }));
            await engine.process(env("doc", "orphan", { id: "orphan", provides: "orphan" }));
            await engine.process(env("doc", "bad1", { id: "bad1", fail: true }));
            await engine.process(env("doc", "bad2", { id: "bad2", fail: true }));
            await engine.process(env("user.changed", "del", { id: "u9", at: 5, op: "delete" }));
            // A fulfillment that a PARKED record still waits for (e.g. recorded by a peer).
            await pool.query(
                `INSERT INTO ${t.table("fulfillments")} (consumer_id, key) VALUES ($1, 'doc:parent')`,
                [c],
            );
            await pool.query(
                `UPDATE ${t.table("deferrals")} SET state = 'DEAD' WHERE consumer_id = $1 AND waiting_for = 'doc:never'`,
                [c],
            );
            const dl = await storage.deadLetters.list({ consumerId: c, limit: 10 });
            expect(dl.items.length).toBe(2);
            await pool.query(
                `UPDATE ${t.table("dead_letters")} SET replayed_at = now() WHERE consumer_id = $1 AND message_id = 'bad1'`,
                [c],
            );
            // Backdate everything by 10 days, then add one fresh inbox row.
            const old = "now() - interval '10 days'";
            await pool.query(
                `UPDATE ${t.table("inbox")} SET processed_at = ${old} WHERE consumer_id = $1`,
                [c],
            );
            await pool.query(
                `UPDATE ${t.table("deferrals")} SET updated_at = ${old} WHERE consumer_id = $1`,
                [c],
            );
            await pool.query(
                `UPDATE ${t.table("fulfillments")} SET fulfilled_at = ${old} WHERE consumer_id = $1`,
                [c],
            );
            await pool.query(
                `UPDATE ${t.table("tombstones")} SET updated_at = ${old} WHERE consumer_id = $1`,
                [c],
            );
            await pool.query(
                `UPDATE ${t.table("dead_letters")} SET last_seen_at = ${old}, replayed_at = CASE WHEN replayed_at IS NULL THEN NULL ELSE ${old} END WHERE consumer_id = $1`,
                [c],
            );
            const inboxBefore = (
                await pool.query(`SELECT 1 FROM ${t.table("inbox")} WHERE consumer_id = $1`, [c])
            ).rowCount;
            await engine.process(env("doc", "fresh", { id: "fresh" }));

            const day = 86_400_000;
            const ttls = {
                inboxMs: day,
                deadLettersMs: day,
                deferralsMs: day,
                fulfillmentsMs: day,
            };
            const first = await pruneOperationalTables(pool, {
                tables: t,
                consumerId: c,
                olderThan: ttls,
                batchSize: 1,
            });
            expect(first).toEqual({
                inbox: inboxBefore,
                deadLetters: 1,
                deferrals: 1,
                fulfillments: 1,
                tombstones: 0,
                outbox: 0,
            });
            const keysLeft = async () =>
                (
                    await pool.query<{ key: string }>(
                        `SELECT key FROM ${t.table("fulfillments")} WHERE consumer_id = $1 ORDER BY key`,
                        [c],
                    )
                ).rows.map((r) => r.key);
            expect(await keysLeft()).toEqual(["doc:parent"]);
            expect(
                (
                    await pool.query(
                        `SELECT message_id FROM ${t.table("inbox")} WHERE consumer_id = $1`,
                        [c],
                    )
                ).rows,
            ).toEqual([{ message_id: "fresh" }]);
            expect(await tombstones(c)).toBe(1);

            const second = await pruneOperationalTables(pool, {
                schema: SCHEMA,
                consumerId: c,
                olderThan: { deadLettersMs: day },
                includeUnreplayedDeadLetters: true,
                pruneTombstones: { olderThanMs: day },
            });
            expect(second).toMatchObject({
                deadLetters: 1,
                tombstones: 1,
                outbox: 0,
                fulfillments: 0,
                inbox: 0,
            });
            expect(await tombstones(c)).toBe(0);

            // Once the waiter is gone (woken + completed), the fulfillment becomes prunable.
            await pool.query(`DELETE FROM ${t.table("deferrals")} WHERE consumer_id = $1`, [c]);
            const third = await pruneOperationalTables(pool, {
                tables: t,
                consumerId: c,
                olderThan: { fulfillmentsMs: day },
            });
            expect(third.fulfillments).toBe(1);
            expect(await keysLeft()).toEqual([]);
        });

        it("rejects invalid TTLs and batch sizes", async () => {
            await expect(
                pruneOperationalTables(pool, { schema: SCHEMA, olderThan: { inboxMs: -1 } }),
            ).rejects.toThrow(/inboxMs/);
            await expect(
                pruneOperationalTables(pool, { schema: SCHEMA, olderThan: {}, batchSize: 0 }),
            ).rejects.toThrow(/batchSize/);
        });
    });
});
