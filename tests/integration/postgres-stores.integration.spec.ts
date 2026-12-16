import { NonRetryableError } from "@meridian/core";
import { createEventEngine, defineEvent, type EventEnvelope } from "@meridian/events";
import {
    createPostgresStorage,
    ensureSchema,
    type PgTransaction,
    type PostgresStorage,
} from "@meridian/postgres";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
    consumer,
    newPool,
    objectSchema,
    pgReachable,
    prepareSchema,
    SCHEMA,
} from "./postgres-helpers.js";

const reachable = await pgReachable();

const env = (type: string, messageId: string, payload: unknown): EventEnvelope => ({
    messageId,
    type,
    payload,
});

type User = { id: string; name?: string; op?: "upsert" | "delete"; at?: number };
const userEvent = defineEvent({
    type: "user.changed",
    mode: "state",
    schema: objectSchema<User>(),
    entity: (p) => ({ type: "user", id: p.id }),
    occurredAt: (p) => p.at ?? 0,
    operation: (p) => p.op ?? "upsert",
});
type Step = { id: string; n: number };
const step = defineEvent({
    type: "order.step",
    mode: "ordered",
    aspect: "status",
    schema: objectSchema<Step>(),
    entity: (p) => ({ type: "order", id: p.id }),
    sequence: (p) => p.n,
});

describe.skipIf(!reachable)("@meridian/postgres stores (live Postgres 16)", () => {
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

    const engineFor = (consumerId: string, s: PostgresStorage<PgTransaction> = storage) =>
        createEventEngine<PgTransaction>({
            consumerId,
            storage: s,
            deferral: { levelIntervalMs: 60_000 },
        });
    const rows = async (consumerId: string): Promise<string[]> =>
        (
            await pool.query<{ id: string }>(
                `SELECT id FROM ${SCHEMA}.it_rows WHERE consumer = $1 ORDER BY id`,
                [consumerId],
            )
        ).rows.map((r) => r.id);
    const log = async (consumerId: string): Promise<string[]> =>
        (
            await pool.query<{ value: string }>(
                `SELECT value FROM ${SCHEMA}.it_log WHERE consumer = $1 ORDER BY seq`,
                [consumerId],
            )
        ).rows.map((r) => r.value);

    it("ensureSchema is idempotent", async () => {
        expect((await ensureSchema(pool, { schema: SCHEMA })).applied).toEqual([]);
        expect((await ensureSchema(pool, { schema: SCHEMA })).applied).toEqual([]);
        const { rows: tables } = await pool.query<{ n: string }>(
            "SELECT count(*)::text AS n FROM information_schema.tables WHERE table_schema = $1 AND table_name LIKE 'meridian\\_%'",
            [SCHEMA],
        );
        expect(tables[0]?.n).toBe("8");
    });

    it("state convergence: same-ms delete vs upsert converges to deleted in both orders", async () => {
        for (const order of [
            ["del", "up"],
            ["up", "del"],
        ] as const) {
            const c = consumer();
            const engine = engineFor(c);
            engine.handle(userEvent, async (p, ctx) => {
                if (p.op === "delete")
                    await ctx.tx.client.query(
                        `DELETE FROM ${SCHEMA}.it_rows WHERE consumer = $1 AND id = $2`,
                        [c, p.id],
                    );
                else
                    await ctx.tx.client.query(
                        `INSERT INTO ${SCHEMA}.it_rows VALUES ($1, $2, $3) ON CONFLICT (consumer, id) DO UPDATE SET name = EXCLUDED.name`,
                        [c, p.id, p.name ?? null],
                    );
            });
            const msgs = {
                del: env("user.changed", "d", { id: "1", op: "delete", at: 100 }),
                up: env("user.changed", "u", { id: "1", name: "x", at: 100 }),
            };
            const statuses = [];
            for (const key of order) statuses.push((await engine.process(msgs[key])).status);
            expect(await rows(c)).toEqual([]);
            expect(statuses).toEqual(
                order[0] === "del" ? ["applied", "tombstoned"] : ["applied", "applied"],
            );
            expect((await engine.process(msgs.up)).status).toBe("duplicate");
        }
    });

    it("ordered 3,1,2 converges via drainOnce", async () => {
        const c = consumer();
        const engine = engineFor(c);
        engine.handle(step, async (p, ctx) => {
            await ctx.tx.client.query(
                `INSERT INTO ${SCHEMA}.it_log (consumer, value) VALUES ($1, $2)`,
                [c, String(p.n)],
            );
        });
        expect(await engine.process(env("order.step", "m3", { id: "o", n: 3 }))).toMatchObject({
            status: "deferred",
            waitingFor: "order:o#seq:status:2",
        });
        expect((await engine.process(env("order.step", "m1", { id: "o", n: 1 }))).status).toBe(
            "applied",
        );
        expect((await engine.process(env("order.step", "m2", { id: "o", n: 2 }))).status).toBe(
            "applied",
        );
        expect(await engine.drainOnce()).toEqual({ claimed: 1, more: false });
        expect(await log(c)).toEqual(["1", "2", "3"]);
        const left = await pool.query(
            `SELECT 1 FROM ${storage.tables.table("deferrals")} WHERE consumer_id = $1`,
            [c],
        );
        expect(left.rowCount).toBe(0);
    });

    it("ctx.deferUntil rolls back the domain tx; ctx.fulfill wakes it", async () => {
        type Doc = { id: string; needs?: string; provides?: string };
        const doc = defineEvent({ type: "doc", mode: "idempotent", schema: objectSchema<Doc>() });
        const c = consumer();
        const engine = engineFor(c);
        engine.handle(doc, async (p, ctx) => {
            await ctx.tx.client.query(`INSERT INTO ${SCHEMA}.it_rows VALUES ($1, $2, null)`, [
                c,
                p.id,
            ]);
            if (p.needs) {
                const parent = await ctx.tx.client.query(
                    `SELECT 1 FROM ${SCHEMA}.it_rows WHERE consumer = $1 AND id = $2`,
                    [c, p.needs],
                );
                if (parent.rowCount === 0) ctx.deferUntil(`doc:${p.needs}`, "parent missing");
            }
            if (p.provides) ctx.fulfill(`doc:${p.provides}`);
        });
        expect(
            await engine.process(env("doc", "child", { id: "child", needs: "parent" })),
        ).toMatchObject({ status: "deferred", waitingFor: "doc:parent" });
        expect(await rows(c)).toEqual([]);
        await engine.process(env("doc", "parent", { id: "parent", provides: "parent" }));
        expect(await storage.deferrals.isFulfilled(c, "doc:parent")).toBe(true);
        await engine.drainOnce();
        expect(await rows(c)).toEqual(["child", "parent"]);
    });

    it("raw pg atomic rollback: handler throws after a domain insert => domain row and inbox claim both absent", async () => {
        const c = consumer();
        const engine = engineFor(c);
        engine.handle(userEvent, async (p, ctx) => {
            await ctx.tx.client.query(`INSERT INTO ${SCHEMA}.it_rows VALUES ($1, $2, 'x')`, [
                c,
                p.id,
            ]);
            throw new NonRetryableError("boom after domain write");
        });
        const result = await engine.process(env("user.changed", "m1", { id: "1", at: 1 }));
        expect(["dead_lettered", "retryable_error"]).toContain(result.status);
        expect(await rows(c)).toEqual([]);
        const inbox = await pool.query(
            `SELECT 1 FROM ${storage.tables.table("inbox")} WHERE consumer_id = $1`,
            [c],
        );
        expect(inbox.rowCount).toBe(0);
        const wm = await pool.query(
            `SELECT 1 FROM ${storage.tables.table("watermarks")} WHERE consumer_id = $1`,
            [c],
        );
        expect(wm.rowCount).toBe(0);
    });

    it("concurrent multi-entity locks [a,b] vs [b,a] across engines/pools: no deadlock, serialized", async () => {
        type Link = { id: string; ids: string[]; at: number };
        const link = defineEvent({
            type: "link",
            mode: "state",
            schema: objectSchema<Link>(),
            entities: (p) => p.ids.map((id) => ({ type: "node", id })),
            occurredAt: (p) => p.at,
        });
        const c = consumer();
        await pool.query(`INSERT INTO ${SCHEMA}.it_counter VALUES ($1, 0)`, [c]);
        const pools = Array.from({ length: 4 }, () => newPool(3));
        try {
            const engines = pools.map((p) => {
                const engine = engineFor(c, createPostgresStorage({ pool: p, schema: SCHEMA }));
                engine.handle(link, async (_p, ctx) => {
                    const { rows: r } = await ctx.tx.client.query<{ n: number }>(
                        `SELECT n FROM ${SCHEMA}.it_counter WHERE consumer = $1`,
                        [c],
                    );
                    await ctx.tx.client.query("SELECT pg_sleep(0.01)");
                    await ctx.tx.client.query(
                        `UPDATE ${SCHEMA}.it_counter SET n = $2 WHERE consumer = $1`,
                        [c, (r[0]?.n ?? 0) + 1],
                    );
                });
                return engine;
            });
            const results = await Promise.all(
                Array.from({ length: 24 }, (_, i) =>
                    engines[i % engines.length]!.process(
                        env("link", `l${i}`, {
                            id: `l${i}`,
                            ids: i % 2 ? ["a", "b"] : ["b", "a"],
                            at: i + 1,
                        }),
                    ),
                ),
            );
            const statuses = results.map((r) => r.status);
            expect(statuses.every((s) => s === "applied" || s === "stale_ignored")).toBe(true);
            const applied = statuses.filter((s) => s === "applied").length;
            expect(applied).toBeGreaterThan(0);
            const counter = await pool.query<{ n: number }>(
                `SELECT n FROM ${SCHEMA}.it_counter WHERE consumer = $1`,
                [c],
            );
            expect(counter.rows[0]?.n).toBe(applied); // no lost update => handlers were serialized
        } finally {
            await Promise.all(pools.map((p) => p.end()));
        }
    });

    it("lease fencing: expired lease is reclaimed and the stale token is fenced", async () => {
        const c = consumer();
        const t0 = 1_700_000_000_000;
        const { record } = await storage.deferrals.schedule({
            consumerId: c,
            envelope: env("x", "m1", { id: "1" }),
            availableAt: t0,
        });
        const [a] = await storage.deferrals.claim({
            consumerId: c,
            limit: 10,
            leaseMs: 50,
            now: t0,
        });
        expect(a).toMatchObject({
            id: record.id,
            state: "CLAIMED",
            attempts: 1,
            leaseExpiresAt: t0 + 50,
        });
        expect(
            await storage.deferrals.claim({ consumerId: c, limit: 10, leaseMs: 50, now: t0 + 10 }),
        ).toHaveLength(0);
        const [b] = await storage.deferrals.claim({
            consumerId: c,
            limit: 10,
            leaseMs: 50,
            now: t0 + 51,
        });
        expect(b).toMatchObject({ id: record.id, attempts: 2 });
        expect(b?.leaseToken).not.toBe(a?.leaseToken);
        expect(await storage.deferrals.complete(record.id, a!.leaseToken!)).toBe(false);
        expect(
            await storage.deferrals.reschedule(record.id, a!.leaseToken!, { availableAt: t0 }),
        ).toBe(false);
        expect(await storage.deferrals.dead(record.id, a!.leaseToken!, "x")).toBe(false);
        expect(await storage.deferrals.complete(record.id, b!.leaseToken!)).toBe(true);
        expect(await storage.deferrals.get(record.id)).toBeUndefined();
        expect(await storage.deferrals.get("not-a-uuid")).toBeUndefined();
    });

    it("sweep claims PARKED records whose key is already fulfilled, batch by batch", async () => {
        const c = consumer();
        const now = Date.now();
        const first = await storage.deferrals.schedule({
            consumerId: c,
            envelope: env("x", "p1", { id: "1" }),
            waitingFor: "k",
            availableAt: now + 60_000,
        });
        const second = await storage.deferrals.schedule({
            consumerId: c,
            envelope: env("x", "p2", { id: "2" }),
            waitingFor: "k",
            availableAt: now + 60_000,
        });
        expect([first.record.state, second.record.state]).toEqual(["PARKED", "PARKED"]);
        // Fulfillment row WITHOUT the wake (crash between schedule and re-check).
        await pool.query(
            `INSERT INTO ${storage.tables.table("fulfillments")} (consumer_id, key) VALUES ($1, 'k')`,
            [c],
        );
        const claimed = await storage.deferrals.claim({
            consumerId: c,
            limit: 1,
            leaseMs: 30_000,
            now,
        });
        expect(claimed).toHaveLength(1);
        expect(claimed[0]).toMatchObject({ state: "CLAIMED", availableAt: now, attempts: 1 });
        const other = await storage.deferrals.get(
            claimed[0]!.id === first.record.id ? second.record.id : first.record.id,
        );
        // Beyond the limit nothing is touched (no unbounded side-update); the next batch claims it.
        expect(other).toMatchObject({ state: "PARKED" });
        const next = await storage.deferrals.claim({
            consumerId: c,
            limit: 1,
            leaseMs: 30_000,
            now,
        });
        expect(next.map((r) => r.id)).toEqual([other!.id]);
        expect(next[0]).toMatchObject({ state: "CLAIMED", availableAt: now, attempts: 1 });
        // Scheduling on an already-fulfilled key is PENDING straight away.
        expect(
            (
                await storage.deferrals.schedule({
                    consumerId: c,
                    envelope: env("x", "p3", { id: "3" }),
                    waitingFor: "k",
                })
            ).record.state,
        ).toBe("PENDING");
    });

    it("concurrent multi-replica claim over > limit fulfilled PARKED rows: no deadlock, no duplicates", async () => {
        const c = consumer();
        const now = Date.now();
        const total = 120;
        const limit = 5;
        const replicas = 6;
        const ids = new Set<string>();
        for (let i = 0; i < total; i += 1) {
            const { record } = await storage.deferrals.schedule({
                consumerId: c,
                envelope: env("x", `mr-${i}`, { id: String(i) }),
                waitingFor: "k",
                availableAt: now + 60_000,
            });
            expect(record.state).toBe("PARKED");
            ids.add(record.id);
        }
        // Fulfilled without wake: every row is a "fulfilled PARKED" candidate.
        await pool.query(
            `INSERT INTO ${storage.tables.table("fulfillments")} (consumer_id, key) VALUES ($1, 'k')`,
            [c],
        );
        // Each replica owns a separate pool so the claims really run on concurrent backends.
        const pools = Array.from({ length: replicas }, () => newPool(2));
        const stores = pools.map((p) => createPostgresStorage({ pool: p, schema: SCHEMA }));
        try {
            const claimedIds: string[] = [];
            await Promise.all(
                stores.map(async (s) => {
                    for (;;) {
                        const batch = await s.deferrals.claim({
                            consumerId: c,
                            limit,
                            leaseMs: 60_000,
                            now,
                        });
                        for (const r of batch) claimedIds.push(r.id);
                        if (batch.length === 0) return;
                    }
                }),
            );
            expect(claimedIds).toHaveLength(total);
            expect(new Set(claimedIds).size).toBe(total);
            expect(new Set(claimedIds)).toEqual(ids);
            const { rows: left } = await pool.query<{ n: string }>(
                `SELECT count(*)::text AS n FROM ${storage.tables.table("deferrals")} WHERE consumer_id = $1 AND state <> 'CLAIMED'`,
                [c],
            );
            expect(left[0]?.n).toBe("0");
        } finally {
            await Promise.all(pools.map((p) => p.end()));
        }
    });

    it("fulfill joins the domain tx: rollback leaves records PARKED, commit wakes them", async () => {
        const c = consumer();
        const { record } = await storage.deferrals.schedule({
            consumerId: c,
            envelope: env("x", "w1", { id: "1" }),
            waitingFor: "doc:p",
        });
        await expect(
            storage.transactions.withTransaction(async (tx) => {
                expect(await storage.deferrals.fulfill(tx, c, ["doc:p", "doc:p"])).toBe(1);
                throw new Error("rollback");
            }),
        ).rejects.toThrow("rollback");
        expect(await storage.deferrals.isFulfilled(c, "doc:p")).toBe(false);
        expect((await storage.deferrals.get(record.id))?.state).toBe("PARKED");
        expect(
            await storage.transactions.withTransaction((tx) =>
                storage.deferrals.fulfill(tx, c, ["doc:p"]),
            ),
        ).toBe(1);
        expect((await storage.deferrals.get(record.id))?.state).toBe("PENDING");
        expect(
            await storage.transactions.withTransaction((tx) =>
                storage.deferrals.fulfill(tx, c, []),
            ),
        ).toBe(0);
    });

    it("schedule is idempotent; reviveDead resets only DEAD records", async () => {
        const c = consumer();
        const e = env("x", "r1", { id: "1", at: new Date(5) });
        const created = await storage.deferrals.schedule({
            consumerId: c,
            envelope: e,
            reason: "first",
        });
        expect(created.created).toBe(true);
        expect(created.record.envelope).toEqual({
            messageId: "r1",
            type: "x",
            payload: { id: "1", at: "1970-01-01T00:00:00.005Z" },
        });
        expect(
            await storage.deferrals.schedule({ consumerId: c, envelope: e, reviveDead: true }),
        ).toMatchObject({
            created: false,
            record: { id: created.record.id, state: "PENDING", reason: "first" },
        });
        const [claimed] = await storage.deferrals.claim({
            consumerId: c,
            limit: 1,
            leaseMs: 1000,
            now: Date.now(),
        });
        expect(
            await storage.deferrals.dead(created.record.id, claimed!.leaseToken!, "poison"),
        ).toBe(true);
        const untouched = await storage.deferrals.schedule({
            consumerId: c,
            envelope: e,
            waitingFor: "k2",
        });
        expect(untouched).toMatchObject({
            created: false,
            record: { state: "DEAD", attempts: 1, lastError: "poison" },
        });
        const revived = await storage.deferrals.schedule({
            consumerId: c,
            envelope: e,
            waitingFor: "k2",
            reason: "replay",
            reviveDead: true,
        });
        expect(revived).toMatchObject({
            created: false,
            record: {
                id: created.record.id,
                state: "PARKED",
                attempts: 0,
                waitingFor: "k2",
                reason: "replay",
                lastError: undefined,
                leaseToken: undefined,
            },
        });
    });

    it("dead letters dedupe per (consumer, message) with occurrences; list/markReplayed/delete", async () => {
        const c = consumer();
        const a1 = await storage.deadLetters.upsert({
            consumerId: c,
            envelope: env("x", "d1", { v: 1 }),
            reason: "r1",
            error: "e1",
        });
        const a2 = await storage.deadLetters.upsert({
            consumerId: c,
            envelope: env("x", "d1", { v: 2 }),
            reason: "r2",
        });
        expect(a2).toMatchObject({
            id: a1.id,
            occurrences: 2,
            reason: "r2",
            lastError: "e1",
            envelope: { payload: { v: 2 } },
        });
        await storage.deadLetters.upsert({
            consumerId: c,
            envelope: env("x", "d2", {}),
            reason: "r",
        });
        await storage.deadLetters.upsert({
            consumerId: c,
            envelope: env("x", "d3", {}),
            reason: "r",
        });
        const page1 = await storage.deadLetters.list({ consumerId: c, limit: 2 });
        expect(page1.items.map((i) => i.messageId)).toEqual(["d1", "d2"]);
        const page2 = await storage.deadLetters.list({
            consumerId: c,
            limit: 2,
            cursor: page1.nextCursor!,
        });
        expect(page2.items.map((i) => i.messageId)).toEqual(["d3"]);
        expect(page2.nextCursor).toBeUndefined();
        expect(await storage.deadLetters.markReplayed(a1.id)).toBe(true);
        expect((await storage.deadLetters.get(a1.id))?.replayedAt).toEqual(expect.any(Number));
        expect(
            (
                await storage.deadLetters.upsert({
                    consumerId: c,
                    envelope: env("x", "d1", {}),
                    reason: "again",
                })
            ).replayedAt,
        ).toBeUndefined();
        expect(await storage.deadLetters.delete(a1.id)).toBe(true);
        expect(await storage.deadLetters.delete(a1.id)).toBe(false);
        expect(await storage.deadLetters.markReplayed("nope")).toBe(false);
    });

    it("used-after-end PgTransaction executor is rejected", async () => {
        let leaked: PgTransaction | undefined;
        await storage.transactions.withTransaction(async (tx) => {
            leaked = tx;
        });
        await expect(storage.inbox.claim(leaked!, "c", "m")).rejects.toThrow(/after it ended/);
    });
});
