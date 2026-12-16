import { performance } from "node:perf_hooks";
import { NonRetryableError } from "@meridian/core";
import { createEventEngine, defineEvent } from "@meridian/events";
import {
    createOutboxRelay,
    createOutboxWriter,
    type DeliveryOutcome,
    type OutboxRecord,
} from "@meridian/events/outbox";
import {
    createPostgresStorage,
    PostgresListenNotifyWakeNotifier,
    pruneOperationalTables,
    type PgTransaction,
    type PostgresStorage,
    type PostgresTransactionBridge,
} from "@meridian/postgres";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
    consumer,
    newPool,
    objectSchema,
    pgReachable,
    prepareSchema,
    SCHEMA,
} from "./postgres-helpers.js";

const reachable = await pgReachable();

type Item = { id: string };
const itemEvent = defineEvent({
    type: "item.created",
    mode: "idempotent",
    schema: objectSchema<Item>(),
});

const deliverAll = async (records: readonly OutboxRecord[]): Promise<DeliveryOutcome[]> =>
    records.map(() => ({ status: "delivered" }));

describe.skipIf(!reachable)("@meridian/postgres outbox (live Postgres 16)", () => {
    let pool: Pool;
    let storage: PostgresStorage<PgTransaction>;

    beforeAll(async () => {
        pool = newPool();
        await pool.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
        await prepareSchema(pool);
        storage = createPostgresStorage({ pool, schema: SCHEMA });
    });
    afterAll(async () => {
        await pool?.end();
    });

    const outboxRows = async (stream: string) =>
        (
            await pool.query<{ message_id: string; state: string; attempts: number }>(
                `SELECT message_id, state, attempts FROM ${storage.tables.table("outbox")} WHERE stream = $1 ORDER BY seq`,
                [stream],
            )
        ).rows;
    const domainRows = async (c: string) =>
        (
            await pool.query<{ id: string }>(
                `SELECT id FROM ${SCHEMA}.it_rows WHERE consumer = $1 ORDER BY id`,
                [c],
            )
        ).rows.map((r) => r.id);

    it("atomic DB + outbox: a throwing handler rolls back the domain row AND the outbox rows", async () => {
        const c = consumer();
        const stream = `s-${c}`;
        const outbox = createOutboxWriter<PgTransaction>({ store: storage.outbox, stream });
        const engine = createEventEngine<PgTransaction>({
            consumerId: c,
            storage,
            outbox,
            deferral: { levelIntervalMs: 60_000 },
        });
        engine.handle(itemEvent, async (p, ctx) => {
            await ctx.tx.client.query(`INSERT INTO ${SCHEMA}.it_rows VALUES ($1, $2, 'x')`, [
                c,
                p.id,
            ]);
            await ctx.publish([
                { type: "item.indexed", payload: p, messageId: `idx-${p.id}` },
                { type: "item.audited", payload: p, messageId: `aud-${p.id}` },
            ]);
            if (p.id === "bad") throw new NonRetryableError("boom after domain + outbox writes");
        });
        expect(
            (await engine.process({ messageId: "m1", type: "item.created", payload: { id: "ok" } }))
                .status,
        ).toBe("applied");
        expect(
            (
                await engine.process({
                    messageId: "m2",
                    type: "item.created",
                    payload: { id: "bad" },
                })
            ).status,
        ).toBe("dead_lettered");
        expect(await domainRows(c)).toEqual(["ok"]);
        expect((await outboxRows(stream)).map((r) => r.message_id)).toEqual(["idx-ok", "aud-ok"]);

        // Same guarantee with a bare transaction (no engine).
        await expect(
            storage.transactions.withTransaction(async (tx) => {
                await tx.client.query(`INSERT INTO ${SCHEMA}.it_rows VALUES ($1, 'raw', 'x')`, [c]);
                await outbox.publish(tx, { type: "raw", payload: 1, messageId: "raw-1" });
                throw new Error("rollback");
            }),
        ).rejects.toThrow("rollback");
        expect(await domainRows(c)).toEqual(["ok"]);
        expect(await outboxRows(stream)).toHaveLength(2);
    });

    it("publishMany is ONE batched statement (UNNEST), order-preserving and messageId-idempotent", async () => {
        const stream = `s-${consumer()}`;
        let statements = 0;
        const base = storage.transactions;
        const counting: PostgresTransactionBridge<PgTransaction> = {
            withTransaction: (fn) => base.withTransaction(fn),
            executor: (tx) => {
                const inner = base.executor(tx);
                return {
                    query: (sql, params) => {
                        statements += 1;
                        return inner.query(sql, params);
                    },
                };
            },
        };
        const counted = createPostgresStorage({ pool, schema: SCHEMA, transactions: counting });
        const writer = createOutboxWriter<PgTransaction>({ store: counted.outbox, stream });
        const messages = Array.from({ length: 500 }, (_, i) => ({
            type: "bulk",
            payload: { i, at: new Date(0) },
            messageId: `b-${String(i).padStart(3, "0")}`,
            ...(i % 2 === 0 ? { key: `k${i % 7}` } : {}),
            headers: { trace: `t${i}` },
        }));
        const ids = await counted.transactions.withTransaction((tx) =>
            writer.publishMany(tx, messages),
        );
        expect(statements).toBe(1);
        expect(ids).toEqual(messages.map((m) => m.messageId));
        const rows = await outboxRows(stream);
        expect(rows.map((r) => r.message_id)).toEqual(ids);
        expect(rows.every((r) => r.state === "PENDING" && r.attempts === 0)).toBe(true);
        // Re-publishing the same ids (e.g. a handler replay) inserts nothing.
        await counted.transactions.withTransaction((tx) =>
            writer.publishMany(tx, messages.slice(0, 10)),
        );
        expect(await outboxRows(stream)).toHaveLength(500);
        // Round-trip: envelope, key and headers reach deliverBatch intact.
        const [first] = await storage.outbox.claim({
            stream,
            limit: 1,
            leaseMs: 1_000,
            now: Date.now(),
        });
        expect(first).toMatchObject({
            key: "k0",
            attempts: 1,
            envelope: {
                messageId: "b-000",
                type: "bulk",
                payload: { i: 0, at: "1970-01-01T00:00:00.000Z" },
                headers: { trace: "t0" },
            },
        });
    });

    it("partial delivery: delivered/dead settle, failures retry with backoff, stale leases are fenced", async () => {
        const stream = `s-${consumer()}`;
        const writer = createOutboxWriter<PgTransaction>({ store: storage.outbox, stream });
        await storage.transactions.withTransaction((tx) =>
            writer.publishMany(
                tx,
                ["ok-1", "flaky", "poison", "ok-2"].map((messageId) => ({
                    type: "t",
                    payload: messageId,
                    messageId,
                })),
            ),
        );
        let t = Date.now();
        let flaky = 1;
        const batches: string[][] = [];
        const relay = createOutboxRelay({
            store: storage.outbox,
            stream,
            now: () => t,
            retryBackoff: () => 5_000,
            deliverBatch: async (records) => {
                batches.push(records.map((r) => r.envelope.messageId));
                return records.map((r): DeliveryOutcome => {
                    if (r.envelope.messageId === "poison")
                        return { status: "dead", error: new Error("rejected") };
                    if (r.envelope.messageId === "flaky" && flaky-- > 0)
                        return { status: "retry", error: "503" };
                    return { status: "delivered" };
                });
            },
        });
        expect(await relay.relayOnce()).toEqual({
            claimed: 4,
            delivered: 2,
            retried: 1,
            dead: 1,
            more: false,
        });
        expect((await relay.relayOnce()).claimed).toBe(0);
        t += 5_000;
        expect(await relay.relayOnce()).toMatchObject({ claimed: 1, delivered: 1 });
        expect(batches).toEqual([["ok-1", "flaky", "poison", "ok-2"], ["flaky"]]);
        const rows = await pool.query<{
            message_id: string;
            state: string;
            attempts: number;
            last_error: string | null;
        }>(
            `SELECT message_id, state, attempts, last_error FROM ${storage.tables.table("outbox")} WHERE stream = $1 ORDER BY seq`,
            [stream],
        );
        expect(rows.rows).toEqual([
            { message_id: "ok-1", state: "DELIVERED", attempts: 1, last_error: null },
            { message_id: "flaky", state: "DELIVERED", attempts: 2, last_error: "503" },
            { message_id: "poison", state: "DEAD", attempts: 1, last_error: "rejected" },
            { message_id: "ok-2", state: "DELIVERED", attempts: 1, last_error: null },
        ]);

        // Lease fencing.
        await storage.transactions.withTransaction((tx) =>
            writer.publish(tx, { type: "t", payload: 0, messageId: "lease" }),
        );
        const [a] = await storage.outbox.claim({ stream, limit: 5, leaseMs: 50, now: t });
        const [b] = await storage.outbox.claim({ stream, limit: 5, leaseMs: 50, now: t + 50 });
        expect(b).toMatchObject({ id: a!.id, attempts: 2 });
        expect(
            await storage.outbox.settle(
                [{ id: a!.id, leaseToken: a!.leaseToken, outcome: "delivered" }],
                t,
            ),
        ).toBe(0);
        expect(
            await storage.outbox.settle(
                [{ id: b!.id, leaseToken: b!.leaseToken, outcome: "delivered" }],
                t,
            ),
        ).toBe(1);

        // Pruning removes only DELIVERED rows past the TTL.
        const pruned = await pruneOperationalTables(pool, {
            tables: storage.tables,
            olderThan: { outboxMs: 0 },
            now: () => t + 60_000,
        });
        expect(pruned.outbox).toBeGreaterThanOrEqual(4);
        expect((await outboxRows(stream)).map((r) => r.state)).toEqual(["DEAD"]);
    });

    it("concurrent relays over separate pools deliver every record exactly once", async () => {
        const stream = `s-${consumer()}`;
        const writer = createOutboxWriter<PgTransaction>({ store: storage.outbox, stream });
        await storage.transactions.withTransaction((tx) =>
            writer.publishMany(
                tx,
                Array.from({ length: 300 }, (_, i) => ({
                    type: "t",
                    payload: i,
                    messageId: `c-${i}`,
                })),
            ),
        );
        const pools = Array.from({ length: 4 }, () => newPool(2));
        const delivered: string[] = [];
        try {
            await Promise.all(
                pools.map(async (p) => {
                    const s = createPostgresStorage({ pool: p, schema: SCHEMA });
                    const relay = createOutboxRelay({
                        store: s.outbox,
                        stream,
                        batchSize: 7,
                        deliverBatch: async (records) => {
                            for (const r of records) delivered.push(r.envelope.messageId);
                            return deliverAll(records);
                        },
                    });
                    while ((await relay.relayOnce()).claimed > 0);
                }),
            );
        } finally {
            await Promise.all(pools.map((p) => p.end()));
        }
        expect(delivered).toHaveLength(300);
        expect(new Set(delivered).size).toBe(300);
        expect((await outboxRows(stream)).every((r) => r.state === "DELIVERED")).toBe(true);
    });

    it("LISTEN/NOTIFY edge wake: commit -> deliverBatch in < 10 ms (median), no level sweep", async () => {
        const stream = `s-${consumer()}`;
        const writer = createOutboxWriter<PgTransaction>({ store: storage.outbox, stream });
        const notifier = new PostgresListenNotifyWakeNotifier({ pool });
        const arrivals = new Map<string, number>();
        const relay = createOutboxRelay({
            store: storage.outbox,
            stream,
            notifier,
            levelIntervalMs: 600_000,
            deliverBatch: async (records) => {
                const at = performance.now();
                for (const r of records) arrivals.set(r.envelope.messageId, at);
                return deliverAll(records);
            },
        });
        try {
            await relay.start();
            await vi.waitFor(() => expect(relay.state).toBe("idle"));
            // Warm up the pool and the LISTEN connection.
            await storage.transactions.withTransaction((tx) =>
                writer.publish(tx, { type: "t", payload: 0, messageId: "warm" }),
            );
            await vi.waitFor(() => expect(arrivals.has("warm")).toBe(true));
            const latencies: number[] = [];
            for (let i = 0; i < 15; i += 1) {
                const id = `w-${i}`;
                await storage.transactions.withTransaction((tx) =>
                    writer.publish(tx, { type: "t", payload: i, messageId: id }),
                );
                const committed = performance.now();
                await vi.waitFor(() => expect(arrivals.has(id)).toBe(true), {
                    timeout: 2_000,
                    interval: 1,
                });
                latencies.push(arrivals.get(id)! - committed);
            }
            latencies.sort((x, y) => x - y);
            const median = latencies[Math.floor(latencies.length / 2)]!;
            console.info(
                `[outbox] edge wake commit->deliverBatch ms: median=${median.toFixed(2)} max=${latencies.at(-1)!.toFixed(2)}`,
            );
            expect(median).toBeLessThan(10);
        } finally {
            await relay.stop();
            await notifier.close();
        }
    });
});
