import { describe, expect, it, vi } from "vitest";
import { defineEvent, InMemoryTransactionProvider, type InMemoryTx } from "../src/index.js";
import { KeyedMutex } from "../src/in-memory/keyed-mutex.js";
import {
    createInMemoryOutboxStore,
    createOutboxRelay,
    createOutboxWriter,
    outboxChannel,
    type DeliveryOutcome,
    type OutboxRecord,
} from "../src/outbox/index.js";
import { clock, env, fixture, objectSchema } from "./engine-helpers.js";

type Item = { id: string };
const itemEvent = defineEvent({
    type: "item.created",
    mode: "idempotent",
    schema: objectSchema<Item>(),
});

function outboxFixture(options: { notify?: boolean } = {}) {
    const c = clock();
    const f = fixture({}, undefined);
    const store = createInMemoryOutboxStore(
        options.notify === false || !f.storage.notifier ? {} : { notifier: f.storage.notifier },
    );
    const writer = createOutboxWriter<InMemoryTx>({ store, now: c.now });
    const tx = new InMemoryTransactionProvider(new KeyedMutex());
    return { ...f, c, store, writer, tx };
}

describe("@meridian/events/outbox", () => {
    it("publish / publishMany commit atomically with the domain tx and roll back with it", async () => {
        const { store, writer, tx } = outboxFixture();
        const ids = await tx.withTransaction(async (t) => [
            await writer.publish(t, { type: "a", payload: 1, messageId: "m1" }),
            ...(await writer.publishMany(t, [
                { type: "b", payload: 2, key: "k" },
                { type: "c", payload: 3 },
            ])),
        ]);
        expect(ids[0]).toBe("m1");
        expect(ids).toHaveLength(3);
        expect(store.rows().map((r) => [r.envelope.type, r.state])).toEqual([
            ["a", "PENDING"],
            ["b", "PENDING"],
            ["c", "PENDING"],
        ]);
        expect(store.rows()[1]?.key).toBe("k");

        await expect(
            tx.withTransaction(async (t) => {
                await writer.publish(t, { type: "x", payload: 0 });
                throw new Error("boom");
            }),
        ).rejects.toThrow("boom");
        expect(store.rows()).toHaveLength(3);
        // Same (stream, messageId) is deduplicated.
        await tx.withTransaction((t) =>
            writer.publish(t, { type: "a", payload: 1, messageId: "m1" }),
        );
        expect(store.rows()).toHaveLength(3);
    });

    it("rejects invalid messages before touching the store", async () => {
        const { writer, tx, store } = outboxFixture();
        await expect(
            tx.withTransaction((t) => writer.publish(t, { type: "", payload: 1 })),
        ).rejects.toMatchObject({
            code: "INVALID_OUTBOX_MESSAGE",
        });
        expect(store.rows()).toHaveLength(0);
        expect(() => createOutboxWriter({ store, stream: "" })).toThrow(/stream/);
    });

    it("relay delivers a batch, retries partial failures, and dead-letters after maxAttempts", async () => {
        const { store, writer, tx, c } = outboxFixture();
        await tx.withTransaction((t) =>
            writer.publishMany(
                t,
                ["ok", "flaky", "bad", "never"].map((m) => ({
                    type: "t",
                    payload: m,
                    messageId: m,
                })),
            ),
        );
        const seen: string[][] = [];
        let flakyFails = 1;
        const relay = createOutboxRelay({
            store,
            now: c.now,
            maxAttempts: 3,
            retryBackoff: () => 1_000,
            deliverBatch: async (records: readonly OutboxRecord[]) => {
                seen.push(records.map((r) => r.envelope.messageId));
                return records.map((r): DeliveryOutcome => {
                    switch (r.envelope.messageId) {
                        case "ok":
                            return { status: "delivered" };
                        case "flaky":
                            return flakyFails-- > 0
                                ? { status: "retry", error: new Error("503") }
                                : { status: "delivered" };
                        case "bad":
                            return { status: "dead", error: "schema rejected" };
                        default:
                            return { status: "retry", error: "down" };
                    }
                });
            },
        });
        expect(await relay.relayOnce()).toEqual({
            claimed: 4,
            delivered: 1,
            retried: 2,
            dead: 1,
            more: false,
        });
        // Not due yet: backoff is honored.
        expect((await relay.relayOnce()).claimed).toBe(0);
        c.advance(1_000);
        expect(await relay.relayOnce()).toMatchObject({ claimed: 2, delivered: 1, retried: 1 });
        c.advance(1_000);
        expect(await relay.relayOnce()).toMatchObject({ claimed: 1, dead: 1 });
        expect(seen).toEqual([["ok", "flaky", "bad", "never"], ["flaky", "never"], ["never"]]);
        const states = Object.fromEntries(
            store.rows().map((r) => [r.envelope.messageId, [r.state, r.attempts]]),
        );
        expect(states).toEqual({
            ok: ["DELIVERED", 1],
            flaky: ["DELIVERED", 2],
            bad: ["DEAD", 1],
            never: ["DEAD", 3],
        });
        expect(store.rows().find((r) => r.envelope.messageId === "never")?.lastError).toMatch(
            /max attempts/,
        );
    });

    it("a throwing deliverBatch or a short outcome array retries the affected records", async () => {
        const { store, writer, tx, c } = outboxFixture();
        await tx.withTransaction((t) =>
            writer.publishMany(t, [
                { type: "t", payload: 1 },
                { type: "t", payload: 2 },
            ]),
        );
        let mode: "throw" | "short" | "ok" = "throw";
        const relay = createOutboxRelay({
            store,
            now: c.now,
            retryBackoff: () => 0,
            deliverBatch: async (records) => {
                if (mode === "throw") throw new Error("broker offline");
                if (mode === "short") return [{ status: "delivered" }];
                return records.map(() => ({ status: "delivered" }));
            },
        });
        expect(await relay.relayOnce()).toMatchObject({ claimed: 2, retried: 2 });
        mode = "short";
        expect(await relay.relayOnce()).toMatchObject({ claimed: 2, delivered: 1, retried: 1 });
        mode = "ok";
        expect(await relay.relayOnce()).toMatchObject({ claimed: 1, delivered: 1 });
        expect(store.rows().every((r) => r.state === "DELIVERED")).toBe(true);
    });

    it("expired leases are re-claimed and stale settlements are fenced", async () => {
        const { store, writer, tx, c } = outboxFixture();
        await tx.withTransaction((t) => writer.publish(t, { type: "t", payload: 1 }));
        const [first] = await store.claim({
            stream: "default",
            limit: 10,
            leaseMs: 100,
            now: c.now(),
        });
        expect(
            await store.claim({ stream: "default", limit: 10, leaseMs: 100, now: c.now() }),
        ).toHaveLength(0);
        c.advance(100);
        const [second] = await store.claim({
            stream: "default",
            limit: 10,
            leaseMs: 100,
            now: c.now(),
        });
        expect(second?.attempts).toBe(2);
        expect(
            await store.settle(
                [{ id: first!.id, leaseToken: first!.leaseToken, outcome: "delivered" }],
                c.now(),
            ),
        ).toBe(0);
        expect(
            await store.settle(
                [{ id: second!.id, leaseToken: second!.leaseToken, outcome: "delivered" }],
                c.now(),
            ),
        ).toBe(1);
    });

    it("streams are isolated and the relay is edge-woken after commit", async () => {
        const { store, tx, storage } = outboxFixture();
        const other = createOutboxWriter<InMemoryTx>({ store, stream: "billing" });
        const delivered: string[] = [];
        const relay = createOutboxRelay({
            store,
            stream: "billing",
            notifier: storage.notifier!,
            levelIntervalMs: 60_000,
            deliverBatch: async (records) => {
                for (const r of records) delivered.push(String(r.envelope.payload));
                return records.map(() => ({ status: "delivered" }));
            },
        });
        await relay.start();
        await vi.waitFor(() => expect(relay.state).toBe("idle"));
        const listener = vi.fn();
        await storage.notifier!.subscribe(outboxChannel("billing"), listener);
        await tx.withTransaction(async (t) => {
            await other.publish(t, { type: "invoice", payload: "inv-1" });
            expect(listener).not.toHaveBeenCalled(); // no wake before commit
        });
        await vi.waitFor(() => expect(delivered).toEqual(["inv-1"]));
        expect(listener).toHaveBeenCalledTimes(1);
        expect(store.rows("default")).toHaveLength(0);
        await relay.stop();
        expect(relay.state).toBe("stopped");
    });

    it("ctx.publish defaults to ctx.tx: deferred/failed handlers roll the outbox back", async () => {
        const store = createInMemoryOutboxStore();
        const { engine } = fixture({ outbox: createOutboxWriter<InMemoryTx>({ store }) });
        const otherTx = new InMemoryTransactionProvider(new KeyedMutex());
        engine.handle(itemEvent, async (p, ctx) => {
            await ctx.publish({ type: "item.indexed", payload: p, messageId: `idx-${p.id}` });
            if (p.id === "fail") throw new Error("handler failed");
            if (p.id === "defer") ctx.deferUntil("later");
            if (p.id === "many")
                await ctx.publish([
                    { type: "a", payload: 1 },
                    { type: "b", payload: 2 },
                ]);
        });
        expect((await engine.process(env("item.created", "1", { id: "ok" }))).status).toBe(
            "applied",
        );
        expect((await engine.process(env("item.created", "2", { id: "fail" }))).status).toBe(
            "retryable_error",
        );
        expect((await engine.process(env("item.created", "3", { id: "defer" }))).status).toBe(
            "deferred",
        );
        expect((await engine.process(env("item.created", "4", { id: "many" }))).status).toBe(
            "applied",
        );
        expect(store.rows().map((r) => r.envelope.messageId)).toEqual([
            "idx-ok",
            "idx-many",
            expect.any(String),
            expect.any(String),
        ]);
        // Explicit tx override.
        await otherTx.withTransaction(async (t) => {
            const { engine: e2 } = fixture({ outbox: createOutboxWriter<InMemoryTx>({ store }) });
            e2.handle(
                itemEvent,
                async (p, ctx) =>
                    void (await ctx.publish(
                        { type: "x", payload: p, messageId: "via-other" },
                        { tx: t },
                    )),
            );
            expect((await e2.process(env("item.created", "5", { id: "o" }))).status).toBe(
                "applied",
            );
            expect(store.rows().some((r) => r.envelope.messageId === "via-other")).toBe(false);
        });
        expect(store.rows().some((r) => r.envelope.messageId === "via-other")).toBe(true);
    });

    it("ctx.publish without an outbox fails the handler with OUTBOX_NOT_CONFIGURED", async () => {
        const { engine } = fixture();
        engine.handle(
            itemEvent,
            async (_p, ctx) => void (await ctx.publish({ type: "x", payload: 1 })),
        );
        const result = await engine.process(env("item.created", "1", { id: "a" }));
        expect(result.status).toBe("retryable_error");
        expect(result.error).toMatchObject({ code: "OUTBOX_NOT_CONFIGURED" });
    });
});
