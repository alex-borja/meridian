import { NonRetryableError } from "@meridian/core";
import { describe, expect, it, vi } from "vitest";
import { compositeKey } from "../src/in-memory/tx-overlay-map.js";
import { defineEvent, type DeferralStore, type InMemoryTx } from "../src/index.js";
import { deferred, env, fixture, objectSchema } from "./engine-helpers.js";

type Step = { id: string; n: number; tag?: string };
const step = defineEvent({
    type: "order.step",
    mode: "ordered",
    aspect: "status",
    schema: objectSchema<Step>(),
    entity: (p) => ({ type: "order", id: p.id }),
    sequence: (p) => p.n,
});

describe("deferrals & DeferralDrainer", () => {
    it("ordered 3,1,2 converges via drainOnce", async () => {
        const { engine, storage } = fixture();
        const applied: number[] = [];
        engine.handle(step, (p, ctx) => ctx.tx.onCommit(() => applied.push(p.n)));
        const r3 = await engine.process(env("order.step", "m3", { id: "o", n: 3 }));
        expect(r3).toMatchObject({ status: "deferred", waitingFor: "order:o#seq:status:2" });
        expect(storage.dump().deferrals[0]?.state).toBe("PARKED");
        expect(storage.dump().inbox).toHaveLength(0);
        expect((await engine.process(env("order.step", "m1", { id: "o", n: 1 }))).status).toBe(
            "applied",
        );
        expect((await engine.process(env("order.step", "m2", { id: "o", n: 2 }))).status).toBe(
            "applied",
        );
        expect(storage.dump().deferrals[0]?.state).toBe("PENDING");
        expect(await engine.drainOnce()).toEqual({ claimed: 1, more: false });
        expect(applied).toEqual([1, 2, 3]);
        expect(storage.dump().deferrals).toHaveLength(0);
    });

    it("started engine is woken by the notifier (edge trigger)", async () => {
        const { engine } = fixture();
        const applied: number[] = [];
        engine.handle(step, (p, ctx) => ctx.tx.onCommit(() => applied.push(p.n)));
        await engine.start();
        for (const n of [3, 2, 1]) await engine.process(env("order.step", `m${n}`, { id: "o", n }));
        await vi.waitFor(() => expect(applied).toEqual([1, 2, 3]));
        await engine.stop();
    });

    it("ctx.deferUntil rolls back the domain tx; ctx.fulfill wakes it", async () => {
        type Doc = { id: string; needs?: string; provides?: string };
        const doc = defineEvent({ type: "doc", mode: "idempotent", schema: objectSchema<Doc>() });
        const { engine, db } = fixture();
        engine.handle(doc, async (p, ctx) => {
            ctx.tx.onCommit(() => db.set(p.id, true));
            if (p.needs && !db.has(p.needs)) ctx.deferUntil(`doc:${p.needs}`, "parent missing");
            if (p.provides) ctx.fulfill(`doc:${p.provides}`);
        });
        expect(
            await engine.process(env("doc", "child", { id: "child", needs: "parent" })),
        ).toMatchObject({
            status: "deferred",
            waitingFor: "doc:parent",
        });
        expect(db.has("child")).toBe(false);
        await engine.process(env("doc", "parent", { id: "parent", provides: "parent" }));
        await engine.drainOnce();
        expect(db.has("child")).toBe(true);
    });

    it("lost-wakeup race: fulfillment committed before the insert is caught by the post-schedule re-check", async () => {
        const base = fixture();
        const inner = base.storage.deferrals;
        // Simulates Postgres READ COMMITTED: the predecessor's fulfillment commits after our domain tx rolled
        // back but before our deferral row exists, and its wake UPDATE cannot see the row we insert next.
        const racing: DeferralStore<InMemoryTx> = {
            schedule: async (input) => {
                const result = await inner.schedule(input);
                if (input.waitingFor) {
                    await base.storage.transactions.withTransaction(async (tx) => {
                        const key = input.waitingFor ?? "";
                        inner.fulfillments.set(tx, compositeKey(input.consumerId, key), {
                            consumerId: input.consumerId,
                            key,
                        });
                    });
                }
                return result;
            },
            fulfill: (tx, c, keys) => inner.fulfill(tx, c, keys),
            isFulfilled: (c, key) => inner.isFulfilled(c, key),
            claim: (input) => inner.claim(input),
            complete: (id, token) => inner.complete(id, token),
            reschedule: (id, token, input) => inner.reschedule(id, token, input),
            dead: (id, token, error) => inner.dead(id, token, error),
            get: (id) => inner.get(id),
        };
        const { engine } = fixture({ storage: { ...base.storage, deferrals: racing } });
        engine.handle(step, () => undefined);
        await engine.process(env("order.step", "m2", { id: "o", n: 2 }));
        expect(inner.all()[0]?.state).toBe("PENDING");
        expect((await engine.drainOnce()).claimed).toBe(1);
    });

    it("upcast is applied exactly once on deferred replay (RAW envelope persisted)", async () => {
        const upcastStep = defineEvent({
            type: "order.v2",
            mode: "ordered",
            schema: objectSchema<Step>(),
            entity: (p) => ({ type: "order", id: p.id }),
            sequence: (p) => p.n,
            schemaVersion: 2,
            upcast: (raw) => ({ ...(raw as Step), tag: `${(raw as Step).tag ?? ""}!` }),
        });
        const { engine, storage } = fixture();
        const tags: string[] = [];
        engine.handle(upcastStep, (p) => void tags.push(p.tag ?? ""));
        await engine.process(
            env("order.v2", "m2", { id: "o", n: 2, tag: "b" }, { schemaVersion: 1 }),
        );
        expect(storage.dump().deferrals[0]?.envelope.payload).toEqual({ id: "o", n: 2, tag: "b" });
        await engine.process(
            env("order.v2", "m1", { id: "o", n: 1, tag: "a" }, { schemaVersion: 1 }),
        );
        await engine.drainOnce();
        expect(tags).toEqual(["a!", "b!"]);
    });

    it("retryable failures back off; exhausted attempts dead-letter and mark the deferral DEAD", async () => {
        const { engine, storage, clock } = fixture({
            deferral: { maxAttempts: 2, levelIntervalMs: 60_000 },
            retry: { backoff: () => 1_000 },
        });
        let calls = 0;
        engine.handle(step, (p) => {
            if (p.n === 2) {
                calls++;
                throw new Error("transient");
            }
        });
        await engine.process(env("order.step", "m2", { id: "o", n: 2 }));
        await engine.process(env("order.step", "m1", { id: "o", n: 1 }));
        await engine.drainOnce();
        expect(storage.dump().deferrals[0]).toMatchObject({
            state: "PENDING",
            attempts: 1,
            lastError: "Error: transient",
        });
        expect((await engine.drainOnce()).claimed).toBe(0);
        clock.advance(1_000);
        await engine.drainOnce();
        expect(calls).toBe(2);
        expect(storage.dump().deferrals[0]?.state).toBe("DEAD");
        expect(storage.dump().deadLetters[0]).toMatchObject({ messageId: "m2", occurrences: 1 });
    });

    it("lease fencing: expired lease is reclaimed; the stale owner's complete is fenced and nothing double-applies", async () => {
        const shared = fixture({ deferral: { leaseMs: 100, levelIntervalMs: 60_000 } });
        const second = fixture({ deferral: { leaseMs: 100, levelIntervalMs: 60_000 } }, shared);
        const gate = deferred<void>();
        const entered = deferred<void>();
        let effects = 0;
        for (const f of [shared, second]) {
            f.engine.handle(step, async (_p, ctx) => {
                entered.resolve();
                await gate.promise;
                ctx.tx.onCommit(() => effects++);
            });
        }
        const { record } = await shared.storage.deferrals.schedule({
            consumerId: "c1",
            envelope: env("order.step", "m1", { id: "o", n: 1 }),
        });
        const first = shared.engine.drainOnce();
        await entered.promise;
        const tokenA = (await shared.storage.deferrals.get(record.id))?.leaseToken;
        shared.clock.advance(101);
        const secondRun = second.engine.drainOnce();
        await vi.waitFor(async () =>
            expect((await shared.storage.deferrals.get(record.id))?.leaseToken).not.toBe(tokenA),
        );
        gate.resolve();
        await Promise.all([first, secondRun]);
        expect(effects).toBe(1);
        expect(await shared.storage.deferrals.get(record.id)).toBeUndefined();
        expect(shared.storage.dump().inbox).toHaveLength(1);
    });
});

describe("DEAD deferrals, replay revive & level sweep", () => {
    type Doc = { id: string; gate?: string; provides?: string };
    const doc = defineEvent({ type: "doc", mode: "idempotent", schema: objectSchema<Doc>() });
    type Mode = "defer" | "poison" | "ok";

    function setup() {
        const f = fixture();
        const state: { mode: Mode; gate?: string; applied: string[] } = {
            mode: "defer",
            applied: [],
        };
        f.engine.handle(doc, (p, ctx) => {
            if (p.gate && state.mode === "poison") throw new NonRetryableError("bug");
            if (p.gate && state.mode === "defer") ctx.deferUntil(`doc:${state.gate ?? p.gate}`);
            if (p.provides) ctx.fulfill(`doc:${p.provides}`);
            ctx.tx.onCommit(() => state.applied.push(p.id));
        });
        return { ...f, state };
    }

    it("DLQ replay that re-defers revives the DEAD deferral and later drains to applied", async () => {
        const { engine, storage, state } = setup();
        await engine.process(env("doc", "child", { id: "child", gate: "g1" }));
        await engine.process(env("doc", "g1", { id: "g1", provides: "g1" }));
        state.mode = "poison";
        await engine.drainOnce();
        expect(storage.dump().deferrals[0]).toMatchObject({ state: "DEAD", attempts: 1 });

        // Live redelivery on a DEAD deferral: ack-able dead_lettered, deferral untouched.
        state.mode = "defer";
        const live = await engine.process(env("doc", "child", { id: "child", gate: "g1" }));
        expect(live).toMatchObject({ status: "dead_lettered" });
        expect(live.reason).toContain("DEAD");
        expect(storage.dump().deferrals[0]).toMatchObject({
            state: "DEAD",
            attempts: 1,
            waitingFor: "doc:g1",
        });

        // Replay re-defers onto a NEW key: record is reset and re-parked.
        const [dl] = (await engine.deadLetters.list()).items;
        state.gate = "g2";
        const replayed = await engine.deadLetters.replay(dl?.id ?? "");
        expect(replayed).toMatchObject({ status: "deferred" });
        expect(storage.dump().deferrals).toHaveLength(1);
        expect(storage.dump().deferrals[0]).toMatchObject({
            state: "PARKED",
            attempts: 0,
            waitingFor: "doc:g2",
            leaseToken: undefined,
            lastError: undefined,
        });

        state.mode = "ok";
        await engine.process(env("doc", "g2", { id: "g2", provides: "g2" }));
        expect(await engine.drainOnce()).toMatchObject({ claimed: 1 });
        expect(state.applied).toContain("child");
        expect(storage.dump().deferrals).toHaveLength(0);
    });

    it("replayBatch also revives; live schedule without reviveDead never touches a DEAD record", async () => {
        const { engine, storage, state } = setup();
        await engine.process(env("doc", "child", { id: "child", gate: "g1" }));
        await engine.process(env("doc", "g1", { id: "g1", provides: "g1" }));
        state.mode = "poison";
        await engine.drainOnce();
        const dead = storage.dump().deferrals[0];
        const res = await storage.deferrals.schedule({
            consumerId: "c1",
            envelope: env("doc", "child", {}),
            waitingFor: "x",
        });
        expect(res.created).toBe(false);
        expect(res.record).toMatchObject({ state: "DEAD", id: dead?.id });
        state.mode = "defer";
        const items = await engine.deadLetters.replayBatch();
        expect(items.map((i) => i.result.status)).toEqual(["deferred"]);
        expect(storage.dump().deferrals[0]).toMatchObject({
            id: dead?.id,
            state: "PENDING",
            attempts: 0,
        });
    });

    it("sweep promotes PARKED records whose key is already fulfilled but never woken", async () => {
        const { engine, storage, state } = setup();
        expect((await engine.process(env("doc", "child", { id: "child", gate: "k" }))).status).toBe(
            "deferred",
        );
        expect(storage.dump().deferrals[0]?.state).toBe("PARKED");
        // Fulfillment recorded WITHOUT the wake (simulates a crash between schedule and the re-check).
        await storage.transactions.withTransaction(async (tx) => {
            storage.deferrals.fulfillments.set(tx, compositeKey("c1", "doc:k"), {
                consumerId: "c1",
                key: "doc:k",
            });
        });
        expect(storage.dump().deferrals[0]?.state).toBe("PARKED");
        state.mode = "ok";
        expect(await engine.drainOnce()).toMatchObject({ claimed: 1 });
        expect(state.applied).toEqual(["child"]);
        expect(storage.dump().deferrals).toHaveLength(0);
    });
});
