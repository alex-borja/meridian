import { createEventEngine, defineEvent } from "@meridian/events";
import {
    createPostgresStorage,
    hashChannelName,
    PostgresListenNotifyWakeNotifier,
    type PgTransaction,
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

describe.skipIf(!reachable)("PostgresListenNotifyWakeNotifier (live Postgres 16)", () => {
    let pool: Pool;

    beforeAll(async () => {
        pool = newPool();
        await prepareSchema(pool);
    });
    afterAll(async () => {
        await pool?.end();
    });

    const listenerPids = async (hashed: string): Promise<number[]> =>
        (
            await pool.query<{ pid: number }>("SELECT pid FROM pg_stat_activity WHERE query = $1", [
                `LISTEN "${hashed}"`,
            ])
        ).rows.map((r) => r.pid);

    it("delivers on ':'/long channels, reconnects after pg_terminate_backend, re-notifies subscribers, closes cleanly", async () => {
        const notifierPool = newPool(4);
        const notifier = new PostgresListenNotifyWakeNotifier({
            pool: notifierPool,
            reconnect: { initialMs: 20, maxMs: 200 },
        });
        const long = `meridian_deferrals:${"x".repeat(80)}`;
        const short = "meridian_deferrals:c1";
        const seen: string[] = [];
        // Concurrent subscribes share ONE connection and one LISTEN per channel.
        const unsubs = await Promise.all([
            notifier.subscribe(long, (ch) => void seen.push(`a:${ch}`)),
            notifier.subscribe(long, (ch) => void seen.push(`b:${ch}`)),
            notifier.subscribe(short, (ch) => void seen.push(`s:${ch}`)),
        ]);
        expect(notifierPool.totalCount).toBe(1);
        expect(hashChannelName(long)).toMatch(/^meridian_[0-9a-f]{32}$/);

        await notifier.notify(long);
        await vi.waitFor(() => expect([...seen].sort()).toEqual([`a:${long}`, `b:${long}`]));
        seen.length = 0;

        const [pid] = await listenerPids(hashChannelName(short)).then(async (p) =>
            p.length ? p : listenerPids(hashChannelName(long)),
        );
        expect(pid).toEqual(expect.any(Number));
        await pool.query("SELECT pg_terminate_backend($1)", [pid]);
        // Post-reconnect level re-check: every subscriber is invoked once without any NOTIFY.
        await vi.waitFor(
            () => expect([...seen].sort()).toEqual([`a:${long}`, `b:${long}`, `s:${short}`]),
            { timeout: 5000 },
        );
        seen.length = 0;

        await notifier.notify(short);
        await vi.waitFor(() => expect(seen).toEqual([`s:${short}`]));

        await unsubs[2]!();
        seen.length = 0;
        await notifier.notify(short);
        await notifier.notify(long);
        await vi.waitFor(() => expect(seen.length).toBe(2));
        expect(seen.every((s) => !s.startsWith("s:"))).toBe(true);

        await notifier.close();
        await notifier.close();
        expect(notifierPool.totalCount - notifierPool.idleCount).toBe(0); // LISTEN client released
        await expect(notifier.subscribe(long, () => undefined)).rejects.toThrow(/closed/);
        await notifierPool.end();
    });

    it("started engine is woken by LISTEN/NOTIFY across instances (post-commit notify)", async () => {
        type Step = { id: string; n: number };
        const step = defineEvent({
            type: "order.step",
            mode: "ordered",
            aspect: "status",
            schema: objectSchema<Step>(),
            entity: (p) => ({ type: "order", id: p.id }),
            sequence: (p) => p.n,
        });
        const c = consumer();
        const listenerNotifier = new PostgresListenNotifyWakeNotifier({ pool });
        const senderNotifier = new PostgresListenNotifyWakeNotifier({ pool });
        const make = (notifier: PostgresListenNotifyWakeNotifier) => {
            const engine = createEventEngine<PgTransaction>({
                consumerId: c,
                storage: createPostgresStorage({ pool, schema: SCHEMA, notifier }),
                deferral: { levelIntervalMs: 60_000 },
            });
            engine.handle(step, async (p, ctx) => {
                await ctx.tx.client.query(
                    `INSERT INTO ${SCHEMA}.it_log (consumer, value) VALUES ($1, $2)`,
                    [c, String(p.n)],
                );
            });
            return engine;
        };
        const drainer = make(listenerNotifier);
        const producer = make(senderNotifier);
        await drainer.start();
        try {
            for (const n of [3, 2, 1])
                await producer.process({
                    messageId: `m${n}`,
                    type: "order.step",
                    payload: { id: "o", n },
                });
            await vi.waitFor(
                async () => {
                    const { rows } = await pool.query<{ value: string }>(
                        `SELECT value FROM ${SCHEMA}.it_log WHERE consumer = $1 ORDER BY seq`,
                        [c],
                    );
                    expect(rows.map((r) => r.value)).toEqual(["1", "2", "3"]);
                },
                { timeout: 10_000 },
            );
        } finally {
            await drainer.stop();
            await senderNotifier.close();
        }
    });
});
