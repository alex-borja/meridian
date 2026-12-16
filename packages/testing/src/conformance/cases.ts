import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { canonicalLockKeys } from "@meridian/events";
import type {
    DeferralRecord,
    EventEnvelope,
    EventStorage,
    OutboxStore,
} from "@meridian/events/ports";
import type { ConformanceCase, ConformanceContext, ConformanceSubject } from "./suite.js";

type Storage = EventStorage<unknown>;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const ROLLBACK = new Error("tck rollback");

/** Deep equality on the JSON view (absent and `undefined` members are equivalent). */
function same(actual: unknown, expected: unknown, message?: string): void {
    const plain = (v: unknown): unknown =>
        v === undefined ? undefined : JSON.parse(JSON.stringify(v));
    assert.deepStrictEqual(plain(actual), plain(expected), message);
}

function inTx<T>(s: Storage, fn: (tx: unknown) => Promise<T>): Promise<T> {
    return s.transactions.withTransaction(fn);
}

async function rolledBack(s: Storage, fn: (tx: unknown) => Promise<unknown>): Promise<void> {
    await assert.rejects(
        inTx(s, async (tx) => {
            await fn(tx);
            throw ROLLBACK;
        }),
        (error) => error === ROLLBACK,
    );
}

function envelope(messageId: string, extra: Partial<EventEnvelope> = {}): EventEnvelope {
    return {
        messageId,
        type: "tck.event",
        payload: { id: messageId, n: 1, nested: { ok: true } },
        ...extra,
    };
}

/** Settles within `ms` or fails the case (used to detect blocking / deadlocks). */
async function within<T>(ms: number, promise: Promise<T>, what: string): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(
            () =>
                reject(
                    new assert.AssertionError({ message: `${what} did not settle within ${ms}ms` }),
                ),
            ms,
        );
    });
    try {
        return await Promise.race([promise, timeout]);
    } finally {
        clearTimeout(timer);
    }
}

function tracked<T>(promise: Promise<T>): { promise: Promise<T>; settled: () => boolean } {
    let done = false;
    const wrapped = promise.finally(() => void (done = true));
    return { promise: wrapped, settled: () => done };
}

function gate(): { wait: Promise<void>; open: () => void } {
    let open = () => undefined as void;
    const wait = new Promise<void>((resolve) => (open = resolve));
    return { wait, open };
}

type Case = Omit<ConformanceCase, "run" | "outbox"> & {
    readonly outbox?: boolean;
    run(s: Storage, ctx: ConformanceContext, subject: ConformanceSubject<unknown>): Promise<void>;
};

const claimInput = (ctx: ConformanceContext, limit = 10, leaseMs = 1_000) => ({
    consumerId: ctx.consumerId,
    limit,
    leaseMs,
    now: ctx.clock.now(),
});

async function claimOne(s: Storage, ctx: ConformanceContext): Promise<DeferralRecord> {
    const [record] = await s.deferrals.claim(claimInput(ctx, 1));
    assert.ok(record, "expected a claimable deferral");
    return record;
}

const CASES: Case[] = [
    // ---------------------------------------------------------------- inbox
    {
        group: "inbox",
        name: "claim is first-wins with read-your-writes and durable on commit",
        async run(s, { consumerId: c }) {
            await inTx(s, async (tx) => {
                assert.equal(await s.inbox.claim(tx, c, "m1"), true);
                assert.equal(await s.inbox.claim(tx, c, "m1"), false, "read-your-writes");
            });
            assert.equal(await inTx(s, (tx) => s.inbox.claim(tx, c, "m1")), false);
            assert.equal(await inTx(s, (tx) => s.inbox.claim(tx, c, "m2")), true);
        },
    },
    {
        group: "inbox",
        name: "rollback discards the claim; claims are scoped per consumer",
        async run(s, { consumerId: c }) {
            await rolledBack(s, (tx) => s.inbox.claim(tx, c, "m1"));
            assert.equal(await inTx(s, (tx) => s.inbox.claim(tx, c, "m1")), true);
            assert.equal(await inTx(s, (tx) => s.inbox.claim(tx, `${c}-other`, "m1")), true);
        },
    },
    {
        group: "inbox",
        name: "a concurrent claim of the same message waits for the first tx and sees its outcome",
        async run(s, { consumerId: c }) {
            for (const commit of [true, false]) {
                const id = commit ? "m-commit" : "m-rollback";
                const hold = gate();
                const claimed = gate();
                const first = inTx(s, async (tx) => {
                    const won = await s.inbox.claim(tx, c, id);
                    claimed.open();
                    await hold.wait;
                    if (!commit) throw ROLLBACK;
                    return won;
                }).catch((error: unknown) =>
                    error === ROLLBACK ? "rolled back" : Promise.reject(error),
                );
                await claimed.wait;
                const second = tracked(inTx(s, (tx) => s.inbox.claim(tx, c, id)));
                await sleep(60);
                assert.equal(second.settled(), false, "second claim must wait for the first tx");
                hold.open();
                same(
                    [await first, await within(5_000, second.promise, "second claim")],
                    commit ? [true, false] : ["rolled back", true],
                );
            }
        },
    },
    // ---------------------------------------------------------------- watermarks
    {
        group: "watermarks",
        name: "round-trips positions per (consumer, entity, aspect); put overwrites without comparison",
        async run(s, { consumerId: c }) {
            const ref = { consumerId: c, entityKey: "order:1", aspect: "default" };
            await inTx(s, async (tx) => {
                assert.equal(await s.watermarks.get(tx, ref), undefined);
                await s.watermarks.put(tx, ref, {
                    version: Number.MAX_SAFE_INTEGER,
                    occurredAtMs: 1_700_000_000_123,
                    messageId: "m9",
                });
                await s.watermarks.put(
                    tx,
                    { ...ref, aspect: "status" },
                    { occurredAtMs: 5, messageId: "m5" },
                );
                await s.watermarks.put(
                    tx,
                    { ...ref, entityKey: "order:2" },
                    { version: 0, messageId: "m0" },
                );
            });
            await inTx(s, async (tx) => {
                same(await s.watermarks.get(tx, ref), {
                    version: Number.MAX_SAFE_INTEGER,
                    occurredAtMs: 1_700_000_000_123,
                    messageId: "m9",
                });
                same(await s.watermarks.get(tx, { ...ref, aspect: "status" }), {
                    occurredAtMs: 5,
                    messageId: "m5",
                });
                same(await s.watermarks.get(tx, { ...ref, entityKey: "order:2" }), {
                    version: 0,
                    messageId: "m0",
                });
                assert.equal(
                    await s.watermarks.get(tx, { ...ref, consumerId: `${c}-other` }),
                    undefined,
                );
                await s.watermarks.put(tx, ref, { version: 1, messageId: "m1" });
            });
            same(await inTx(s, (tx) => s.watermarks.get(tx, ref)), { version: 1, messageId: "m1" });
        },
    },
    {
        group: "watermarks",
        name: "uncommitted writes are invisible to other transactions; rollback discards them",
        async run(s, { consumerId: c }) {
            const ref = { consumerId: c, entityKey: "order:1", aspect: "default" };
            await inTx(s, async (tx) => {
                await s.watermarks.put(tx, ref, { version: 3, messageId: "m3" });
                const seen = await within(
                    5_000,
                    inTx(s, (other) => s.watermarks.get(other, ref)),
                    "concurrent read",
                );
                assert.equal(seen, undefined, "dirty read");
            });
            same(await inTx(s, (tx) => s.watermarks.get(tx, ref)), { version: 3, messageId: "m3" });
            await rolledBack(s, (tx) => s.watermarks.put(tx, ref, { version: 4, messageId: "m4" }));
            same(await inTx(s, (tx) => s.watermarks.get(tx, ref)), { version: 3, messageId: "m3" });
        },
    },
    // ---------------------------------------------------------------- tombstones
    {
        group: "tombstones",
        name: "round-trip, overwrite, per-(consumer, entity) scope and rollback",
        async run(s, { consumerId: c }) {
            await inTx(s, async (tx) => {
                assert.equal(await s.tombstones.get(tx, c, "user:1"), undefined);
                await s.tombstones.put(tx, c, "user:1", {
                    version: 7,
                    occurredAtMs: 10,
                    messageId: "d7",
                });
            });
            await rolledBack(s, (tx) =>
                s.tombstones.put(tx, c, "user:2", { version: 1, messageId: "d1" }),
            );
            await inTx(s, async (tx) => {
                same(await s.tombstones.get(tx, c, "user:1"), {
                    version: 7,
                    occurredAtMs: 10,
                    messageId: "d7",
                });
                assert.equal(await s.tombstones.get(tx, c, "user:2"), undefined, "rolled back");
                assert.equal(await s.tombstones.get(tx, `${c}-other`, "user:1"), undefined);
                await s.tombstones.put(tx, c, "user:1", { occurredAtMs: 3, messageId: "d3" });
            });
            same(await inTx(s, (tx) => s.tombstones.get(tx, c, "user:1")), {
                occurredAtMs: 3,
                messageId: "d3",
            });
        },
    },
    // ---------------------------------------------------------------- locks
    {
        group: "locks",
        name: "overlapping key sets serialize, opposite orders never deadlock, disjoint keys run concurrently",
        async run(s, { consumerId: c }) {
            const log: string[] = [];
            const started = gate();
            const work = (name: string, entities: string[], holdMs: number) =>
                inTx(s, async (tx) => {
                    await s.locks.lockAll(tx, canonicalLockKeys(c, entities));
                    log.push(`${name}+`);
                    if (name === "A") started.open();
                    await sleep(holdMs);
                    log.push(`${name}-`);
                });
            const a = work("A", ["acct:1", "acct:2", "acct:3"], 150);
            await started.wait;
            const b = work("B", ["acct:3", "acct:2", "acct:1", "acct:2"], 10);
            const d = work("C", ["acct:9"], 10);
            await within(10_000, Promise.all([a, b, d]), "lock holders (deadlock?)");
            assert.ok(log.indexOf("B+") > log.indexOf("A-"), `B overlapped A: ${log.join(" ")}`);
            assert.ok(
                log.indexOf("C+") < log.indexOf("A-"),
                `disjoint C was blocked: ${log.join(" ")}`,
            );
        },
    },
    {
        group: "locks",
        name: "locks are released when the transaction rolls back; empty key list is a no-op",
        async run(s, { consumerId: c }) {
            const keys = canonicalLockKeys(c, ["acct:1"]);
            await rolledBack(s, (tx) => s.locks.lockAll(tx, keys));
            await within(
                5_000,
                inTx(s, (tx) => s.locks.lockAll(tx, keys)),
                "re-lock after rollback",
            );
            await inTx(s, (tx) => s.locks.lockAll(tx, []));
        },
    },
    // ---------------------------------------------------------------- deferrals
    {
        group: "deferrals",
        name: "schedule is PENDING at now, idempotent per (consumer, messageId), stores the RAW envelope JSON-serialized",
        async run(s, { consumerId: c, clock }) {
            const at = new Date("2026-01-02T03:04:05.678Z");
            const first = await s.deferrals.schedule({
                consumerId: c,
                envelope: envelope("m1", {
                    occurredAt: at,
                    schemaVersion: 2,
                    headers: { trace: "t1" },
                }),
                reason: "retry later",
            });
            assert.equal(first.created, true);
            same(
                {
                    ...first.record,
                    id: typeof first.record.id,
                },
                {
                    id: "string",
                    consumerId: c,
                    messageId: "m1",
                    type: "tck.event",
                    envelope: {
                        ...envelope("m1"),
                        occurredAt: at.toISOString(),
                        schemaVersion: 2,
                        headers: { trace: "t1" },
                    },
                    schemaVersion: 2,
                    state: "PENDING",
                    attempts: 0,
                    availableAt: clock.now(),
                    reason: "retry later",
                    createdAt: clock.now(),
                    updatedAt: clock.now(),
                },
            );
            same(await s.deferrals.get(first.record.id), first.record, "get matches schedule");
            clock.advance(10);
            const again = await s.deferrals.schedule({
                consumerId: c,
                envelope: envelope("m1"),
                waitingFor: "k",
            });
            assert.equal(again.created, false);
            same(again.record, first.record, "existing record returned untouched");
            const other = await s.deferrals.schedule({
                consumerId: `${c}-other`,
                envelope: envelope("m1"),
            });
            assert.equal(other.created, true);
            assert.notEqual(other.record.id, first.record.id);
        },
    },
    {
        group: "deferrals",
        name: "waitingFor parks the record; a key that is already fulfilled schedules PENDING",
        async run(s, ctx) {
            const { consumerId: c, clock } = ctx;
            const parked = await s.deferrals.schedule({
                consumerId: c,
                envelope: envelope("m1"),
                waitingFor: "order:1#seq:default:1",
                availableAt: clock.now() + 50,
            });
            same(
                [parked.record.state, parked.record.waitingFor, parked.record.availableAt],
                ["PARKED", "order:1#seq:default:1", clock.now() + 50],
            );
            same(await s.deferrals.claim(claimInput(ctx)), [], "PARKED is not claimable");
            await inTx(s, (tx) => s.deferrals.fulfill(tx, c, ["ready"]));
            const late = await s.deferrals.schedule({
                consumerId: c,
                envelope: envelope("m2"),
                waitingFor: "ready",
            });
            assert.equal(late.record.state, "PENDING");
        },
    },
    {
        group: "deferrals",
        name: "claim takes due records only, oldest first, up to limit, per consumer; increments attempts and leases",
        async run(s, ctx) {
            const { consumerId: c, clock } = ctx;
            const t0 = clock.now();
            const late = await s.deferrals.schedule({
                consumerId: c,
                envelope: envelope("late"),
                availableAt: t0 + 30,
            });
            clock.advance(1);
            await s.deferrals.schedule({
                consumerId: c,
                envelope: envelope("now"),
                availableAt: t0,
            });
            clock.advance(1);
            const mid = await s.deferrals.schedule({
                consumerId: c,
                envelope: envelope("mid"),
                availableAt: t0 + 10,
            });
            await s.deferrals.schedule({
                consumerId: `${c}-other`,
                envelope: envelope("foreign"),
                availableAt: t0,
            });
            same(
                (await s.deferrals.claim({ ...claimInput(ctx), now: t0 + 5 })).map(
                    (r) => r.messageId,
                ),
                ["now"],
            );
            clock.advance(100);
            const batch = await s.deferrals.claim({ ...claimInput(ctx, 2, 500), now: clock.now() });
            same(
                batch.map((r) => r.id),
                [mid.record.id, late.record.id],
            );
            for (const r of batch) {
                same(
                    [r.state, r.attempts, r.leaseExpiresAt, typeof r.leaseToken],
                    ["CLAIMED", 1, clock.now() + 500, "string"],
                );
                same(await s.deferrals.get(r.id), r, "get reflects the claim");
            }
            assert.notEqual(
                batch[0]?.leaseToken,
                batch[1]?.leaseToken,
                "lease tokens are per record",
            );
            same(await s.deferrals.claim(claimInput(ctx)), [], "leased records are not re-claimed");
        },
    },
    {
        group: "deferrals",
        name: "lease fencing: stale tokens affect nothing; an expired lease is re-claimed with a new token",
        async run(s, ctx) {
            const { consumerId: c, clock } = ctx;
            const { record } = await s.deferrals.schedule({
                consumerId: c,
                envelope: envelope("m1"),
            });
            const first = await claimOne(s, ctx);
            clock.advance(999);
            same(await s.deferrals.claim({ ...claimInput(ctx), leaseMs: 1_000 }), []);
            clock.advance(1);
            const second = await claimOne(s, ctx);
            same([second.id, second.attempts], [record.id, 2]);
            assert.notEqual(second.leaseToken, first.leaseToken);
            const stale = first.leaseToken ?? "";
            same(
                [
                    await s.deferrals.complete(record.id, stale),
                    await s.deferrals.reschedule(record.id, stale, { availableAt: clock.now() }),
                    await s.deferrals.dead(record.id, stale, "x"),
                ],
                [false, false, false],
            );
            assert.equal((await s.deferrals.get(record.id))?.state, "CLAIMED");
            assert.equal(await s.deferrals.complete(record.id, second.leaseToken ?? ""), true);
            assert.equal(
                await s.deferrals.get(record.id),
                undefined,
                "complete removes the record",
            );
            assert.equal(await s.deferrals.complete(record.id, second.leaseToken ?? ""), false);
        },
    },
    {
        group: "deferrals",
        name: "reschedule returns to PENDING (or re-parks) with lastError; dead is terminal and never claimed",
        async run(s, ctx) {
            const { consumerId: c, clock } = ctx;
            const { record } = await s.deferrals.schedule({
                consumerId: c,
                envelope: envelope("m1"),
            });
            let claimed = await claimOne(s, ctx);
            assert.equal(
                await s.deferrals.reschedule(record.id, claimed.leaseToken ?? "", {
                    availableAt: clock.now() + 100,
                    error: "boom",
                }),
                true,
            );
            const pending = await s.deferrals.get(record.id);
            same(
                [
                    pending?.state,
                    pending?.availableAt,
                    pending?.lastError,
                    pending?.leaseToken,
                    pending?.attempts,
                ],
                ["PENDING", clock.now() + 100, "boom", undefined, 1],
            );
            same(await s.deferrals.claim(claimInput(ctx)), [], "not due yet");
            clock.advance(100);
            claimed = await claimOne(s, ctx);
            assert.equal(
                await s.deferrals.reschedule(record.id, claimed.leaseToken ?? "", {
                    availableAt: clock.now(),
                    waitingFor: "parent:1",
                }),
                true,
            );
            same(
                [
                    (await s.deferrals.get(record.id))?.state,
                    (await s.deferrals.get(record.id))?.waitingFor,
                ],
                ["PARKED", "parent:1"],
            );
            assert.equal(await inTx(s, (tx) => s.deferrals.fulfill(tx, c, ["parent:1"])), 1);
            claimed = await claimOne(s, ctx);
            assert.equal(claimed.attempts, 3);
            assert.equal(
                await s.deferrals.dead(record.id, claimed.leaseToken ?? "", "gave up"),
                true,
            );
            same(
                [
                    (await s.deferrals.get(record.id))?.state,
                    (await s.deferrals.get(record.id))?.lastError,
                ],
                ["DEAD", "gave up"],
            );
            clock.advance(10_000_000);
            same(await s.deferrals.claim(claimInput(ctx)), [], "DEAD is never claimed");
            const next = await s.deferrals.schedule({ consumerId: c, envelope: envelope("m2") });
            const lease = await claimOne(s, ctx);
            assert.equal(lease.id, next.record.id);
            await s.deferrals.reschedule(lease.id, lease.leaseToken ?? "", {
                availableAt: clock.now() + 20,
                waitingFor: "parent:1",
            });
            same(
                [
                    (await s.deferrals.get(lease.id))?.state,
                    (await s.deferrals.get(lease.id))?.availableAt,
                ],
                ["PENDING", clock.now() + 20],
                "re-parking on an already-fulfilled key is PENDING at availableAt",
            );
        },
    },
    {
        group: "deferrals",
        name: "fulfill joins the tx: rollback keeps PARKED, commit wakes; idempotent and consumer-scoped",
        async run(s, { consumerId: c, clock }) {
            const key = "order:1#seq:status:1";
            const a = await s.deferrals.schedule({
                consumerId: c,
                envelope: envelope("m2"),
                waitingFor: key,
                availableAt: clock.now() + 5_000,
            });
            const b = await s.deferrals.schedule({
                consumerId: c,
                envelope: envelope("m3"),
                waitingFor: "other",
            });
            const foreign = await s.deferrals.schedule({
                consumerId: `${c}-other`,
                envelope: envelope("m2"),
                waitingFor: key,
            });
            await rolledBack(s, (tx) => s.deferrals.fulfill(tx, c, [key]));
            same(
                [
                    (await s.deferrals.get(a.record.id))?.state,
                    await s.deferrals.isFulfilled(c, key),
                ],
                ["PARKED", false],
            );
            assert.equal(await inTx(s, (tx) => s.deferrals.fulfill(tx, c, [key, key])), 1);
            const woken = await s.deferrals.get(a.record.id);
            same(
                [woken?.state, woken?.availableAt],
                ["PENDING", clock.now()],
                "woken records are available now",
            );
            same(
                [
                    (await s.deferrals.get(b.record.id))?.state,
                    (await s.deferrals.get(foreign.record.id))?.state,
                    await s.deferrals.isFulfilled(c, key),
                    await s.deferrals.isFulfilled(`${c}-other`, key),
                ],
                ["PARKED", "PARKED", true, false],
            );
            assert.equal(await inTx(s, (tx) => s.deferrals.fulfill(tx, c, [key])), 0, "idempotent");
            assert.equal(await inTx(s, (tx) => s.deferrals.fulfill(tx, c, [])), 0);
        },
    },
    {
        group: "deferrals",
        name: "claim sweeps PARKED records whose key was fulfilled without waking them (lost-wakeup window), batch by batch",
        async run(s, ctx) {
            const { consumerId: c, clock } = ctx;
            const scheduled = gate();
            // A fulfillment still uncommitted while the records are scheduled cannot see (wake) them.
            await inTx(s, async (tx) => {
                await s.deferrals.fulfill(tx, c, ["done"]);
                const parked = (async () => {
                    for (const id of ["m1", "m2", "m3"]) {
                        const { record } = await within(
                            5_000,
                            s.deferrals.schedule({
                                consumerId: c,
                                envelope: envelope(id),
                                waitingFor: "done",
                                availableAt: clock.now() + 3_600_000,
                            }),
                            "schedule during an open fulfillment",
                        );
                        assert.equal(
                            record.state,
                            "PARKED",
                            "uncommitted fulfillment is invisible",
                        );
                    }
                })();
                await parked;
                scheduled.open();
            });
            await scheduled.wait;
            assert.equal(await s.deferrals.isFulfilled(c, "done"), true);
            clock.advance(1);
            const sizes: number[] = [];
            for (let i = 0; i < 4; i++) {
                const batch = await s.deferrals.claim(claimInput(ctx, 2));
                sizes.push(batch.length);
                for (const r of batch) assert.equal(r.state, "CLAIMED");
            }
            same(sizes, [2, 1, 0, 0]);
        },
    },
    {
        group: "deferrals",
        name: "reviveDead resets only DEAD records; default schedule leaves DEAD untouched",
        async run(s, ctx) {
            const { consumerId: c, clock } = ctx;
            const { record } = await s.deferrals.schedule({
                consumerId: c,
                envelope: envelope("m1"),
                reason: "first",
            });
            const claimed = await claimOne(s, ctx);
            await s.deferrals.dead(record.id, claimed.leaseToken ?? "", "poison");
            const untouched = await s.deferrals.schedule({
                consumerId: c,
                envelope: envelope("m1"),
            });
            same([untouched.created, untouched.record.state], [false, "DEAD"]);
            clock.advance(5);
            const revived = await s.deferrals.schedule({
                consumerId: c,
                envelope: envelope("m1", { payload: { v: 2 } }),
                waitingFor: "parent:9",
                availableAt: clock.now() + 7,
                reason: "revived",
                reviveDead: true,
            });
            same(
                {
                    created: revived.created,
                    id: revived.record.id,
                    state: revived.record.state,
                    attempts: revived.record.attempts,
                    waitingFor: revived.record.waitingFor,
                    availableAt: revived.record.availableAt,
                    reason: revived.record.reason,
                    payload: revived.record.envelope.payload,
                    leaseToken: revived.record.leaseToken,
                    leaseExpiresAt: revived.record.leaseExpiresAt,
                    lastError: revived.record.lastError,
                },
                {
                    created: false,
                    id: record.id,
                    state: "PARKED",
                    attempts: 0,
                    waitingFor: "parent:9",
                    availableAt: clock.now() + 7,
                    reason: "revived",
                    payload: { v: 2 },
                },
            );
            const live = await s.deferrals.schedule({ consumerId: c, envelope: envelope("m2") });
            const again = await s.deferrals.schedule({
                consumerId: c,
                envelope: envelope("m2"),
                waitingFor: "x",
                reviveDead: true,
            });
            same(again.record, live.record, "non-DEAD records are never touched");
        },
    },
    {
        group: "deferrals",
        name: "unknown or malformed ids resolve undefined / false",
        async run(s) {
            for (const id of [randomUUID(), "not-a-uuid", ""]) {
                assert.equal(await s.deferrals.get(id), undefined);
                same(
                    [
                        await s.deferrals.complete(id, randomUUID()),
                        await s.deferrals.reschedule(id, "t", { availableAt: 0 }),
                        await s.deferrals.dead(id, "t", "e"),
                    ],
                    [false, false, false],
                );
            }
        },
    },
    {
        group: "deferrals",
        name: "optional fields round-trip as absent (never null); payloads keep unicode, numbers and nesting",
        async run(s, { consumerId: c, clock }) {
            const payload = {
                text: 'ünïcødé 🚀 "quoted" \\ \n',
                big: 2 ** 53 - 1,
                neg: -0.5,
                list: [1, "two", null, { deep: [true] }],
            };
            const bare = await s.deferrals.schedule({
                consumerId: c,
                envelope: { messageId: "bare", type: "t", payload, occurredAt: 1_700_000_000_000 },
            });
            const expected = {
                id: bare.record.id,
                consumerId: c,
                messageId: "bare",
                type: "t",
                envelope: { messageId: "bare", type: "t", payload, occurredAt: 1_700_000_000_000 },
                state: "PENDING",
                attempts: 0,
                availableAt: clock.now(),
                createdAt: clock.now(),
                updatedAt: clock.now(),
            };
            same(bare.record, expected);
            same(await s.deferrals.get(bare.record.id), expected);
            for (const key of [
                "schemaVersion",
                "waitingFor",
                "leaseToken",
                "leaseExpiresAt",
                "reason",
                "lastError",
            ] as const)
                assert.equal(
                    (await s.deferrals.get(bare.record.id))?.[key],
                    undefined,
                    `${key} must be undefined`,
                );
            const dl = await s.deadLetters.upsert({
                consumerId: c,
                envelope: {
                    messageId: "bare",
                    type: "t",
                    payload,
                    occurredAt: "2026-01-01T00:00:00.000Z",
                },
                reason: "x",
            });
            same(
                [dl.lastError, dl.replayedAt, dl.envelope],
                [
                    undefined,
                    undefined,
                    {
                        messageId: "bare",
                        type: "t",
                        payload,
                        occurredAt: "2026-01-01T00:00:00.000Z",
                    },
                ],
            );
            assert.equal((await s.deadLetters.get(dl.id))?.lastError, undefined);
            assert.equal((await s.deadLetters.get(dl.id))?.replayedAt, undefined);
        },
    },
    {
        group: "deferrals",
        name: "payload strings containing NUL (\\u0000) are stored and returned intact",
        async run(s, { consumerId: c }) {
            const payload = { text: "a\u0000b" };
            const { record } = await s.deferrals.schedule({
                consumerId: c,
                envelope: { messageId: "nul", type: "t", payload },
            });
            same((await s.deferrals.get(record.id))?.envelope.payload, payload);
            const dl = await s.deadLetters.upsert({
                consumerId: c,
                envelope: { messageId: "nul", type: "t", payload },
                reason: "x",
            });
            same((await s.deadLetters.get(dl.id))?.envelope.payload, payload);
        },
    },
    // ---------------------------------------------------------------- dead letters
    {
        group: "deadLetters",
        name: "upsert dedupes per (consumer, messageId): occurrences, latest envelope/reason, sticky lastError, replay reset",
        async run(s, { consumerId: c, clock }) {
            const t0 = clock.now();
            const first = await s.deadLetters.upsert({
                consumerId: c,
                envelope: envelope("m1", { occurredAt: new Date(t0) }),
                reason: "poison",
                error: "e1",
            });
            same(
                { ...first, id: typeof first.id },
                {
                    id: "string",
                    consumerId: c,
                    messageId: "m1",
                    type: "tck.event",
                    envelope: { ...envelope("m1"), occurredAt: new Date(t0).toISOString() },
                    reason: "poison",
                    lastError: "e1",
                    occurrences: 1,
                    firstSeenAt: t0,
                    lastSeenAt: t0,
                },
            );
            same(await s.deadLetters.get(first.id), first);
            clock.advance(5);
            assert.equal(await s.deadLetters.markReplayed(first.id), true);
            assert.equal((await s.deadLetters.get(first.id))?.replayedAt, t0 + 5);
            clock.advance(5);
            const again = await s.deadLetters.upsert({
                consumerId: c,
                envelope: envelope("m1", { type: "tck.v2", payload: { v: 2 } }),
                reason: "max_attempts",
            });
            same(
                { ...again, envelope: again.envelope.payload },
                {
                    ...first,
                    type: "tck.v2",
                    envelope: { v: 2 },
                    reason: "max_attempts",
                    lastError: "e1",
                    occurrences: 2,
                    lastSeenAt: t0 + 10,
                    replayedAt: undefined,
                },
            );
            const foreign = await s.deadLetters.upsert({
                consumerId: `${c}-other`,
                envelope: envelope("m1"),
                reason: "x",
            });
            assert.notEqual(foreign.id, first.id);
            assert.equal(foreign.occurrences, 1);
        },
    },
    {
        group: "deadLetters",
        name: "list orders by (firstSeenAt, id), paginates with an opaque cursor, scopes per consumer",
        async run(s, { consumerId: c, clock }) {
            const ids: { id: string; at: number }[] = [];
            for (const m of ["m1", "m2", "m3", "m4"]) {
                const r = await s.deadLetters.upsert({
                    consumerId: c,
                    envelope: envelope(m),
                    reason: "x",
                });
                ids.push({ id: r.id, at: r.firstSeenAt });
                if (m !== "m2") clock.advance(1); // m2 and m3 share firstSeenAt => id breaks the tie
            }
            await s.deadLetters.upsert({
                consumerId: `${c}-other`,
                envelope: envelope("m0"),
                reason: "x",
            });
            const expected = [...ids]
                .sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1))
                .map((r) => r.id);
            const seen: string[] = [];
            let cursor: string | undefined;
            let pages = 0;
            do {
                const page = await s.deadLetters.list({
                    consumerId: c,
                    limit: 3,
                    ...(cursor === undefined ? {} : { cursor }),
                });
                seen.push(...page.items.map((r) => r.id));
                cursor = page.nextCursor;
                pages += 1;
            } while (cursor !== undefined && pages < 10);
            same([seen, pages], [expected, 2]);
            const exact = await s.deadLetters.list({ consumerId: c, limit: 4 });
            same(
                [exact.items.length, exact.nextCursor],
                [4, undefined],
                "no cursor when nothing follows",
            );
            same(await s.deadLetters.list({ consumerId: `${c}-none`, limit: 5 }), {
                items: [],
                nextCursor: undefined,
            });
        },
    },
    {
        group: "deadLetters",
        name: "markReplayed / delete / get are id-based; unknown or malformed ids resolve undefined / false",
        async run(s, { consumerId: c }) {
            const r = await s.deadLetters.upsert({
                consumerId: c,
                envelope: envelope("m1"),
                reason: "x",
            });
            same(
                [
                    await s.deadLetters.delete(r.id),
                    await s.deadLetters.delete(r.id),
                    await s.deadLetters.get(r.id),
                ],
                [true, false, undefined],
            );
            for (const id of [randomUUID(), "not-a-uuid", ""]) {
                same(
                    [
                        await s.deadLetters.get(id),
                        await s.deadLetters.markReplayed(id),
                        await s.deadLetters.delete(id),
                    ],
                    [undefined, false, false],
                );
            }
        },
    },
    // ---------------------------------------------------------------- outbox
    {
        group: "outbox",
        outbox: true,
        name: "append commits with the domain tx and dedupes (stream, messageId)",
        async run(s, { stream, clock }, subject) {
            const outbox = subject.outbox as OutboxStore<unknown>;
            const t0 = clock.now();
            const entry = (m: string, key?: string) => ({
                id: randomUUID(),
                envelope: envelope(m),
                ...(key ? { key } : {}),
            });
            await rolledBack(s, (tx) => outbox.append(tx, stream, [entry("m0")], t0));
            same(
                await outbox.claim({ stream, limit: 10, leaseMs: 1_000, now: t0 }),
                [],
                "rolled-back append is invisible",
            );
            const fresh = await inTx(s, (tx) =>
                outbox.append(tx, stream, [entry("m1", "k1"), entry("m2"), entry("m1")], t0),
            );
            assert.equal(fresh, 2, "in-batch duplicate counted once");
            assert.equal(
                await inTx(s, (tx) => outbox.append(tx, stream, [entry("m2"), entry("m3")], t0)),
                1,
            );
            await inTx(s, (tx) => outbox.append(tx, `${stream}-other`, [entry("m1")], t0));
            const claimed = await outbox.claim({ stream, limit: 10, leaseMs: 1_000, now: t0 });
            same(
                claimed.map((r) => ({ ...r, id: typeof r.id, leaseToken: typeof r.leaseToken })),
                ["m1", "m2", "m3"].map((m) => ({
                    id: "string",
                    stream,
                    envelope: envelope(m),
                    ...(m === "m1" ? { key: "k1" } : {}),
                    attempts: 1,
                    createdAt: t0,
                    availableAt: t0,
                    leaseToken: "string",
                })),
            );
        },
    },
    {
        group: "outbox",
        outbox: true,
        name: "claim takes due records oldest first up to limit; leases fence and expire",
        async run(s, { stream, clock }, subject) {
            const outbox = subject.outbox as OutboxStore<unknown>;
            const t0 = clock.now();
            for (const m of ["m1", "m2", "m3"])
                await inTx(s, (tx) =>
                    outbox.append(tx, stream, [{ id: randomUUID(), envelope: envelope(m) }], t0),
                );
            const first = await outbox.claim({ stream, limit: 2, leaseMs: 100, now: t0 });
            same(
                first.map((r) => r.envelope.messageId),
                ["m1", "m2"],
            );
            same(
                (await outbox.claim({ stream, limit: 10, leaseMs: 100, now: t0 + 99 })).map(
                    (r) => r.envelope.messageId,
                ),
                ["m3"],
            );
            const again = await outbox.claim({ stream, limit: 10, leaseMs: 100, now: t0 + 100 });
            same(
                again.map((r) => [r.envelope.messageId, r.attempts]),
                [
                    ["m1", 2],
                    ["m2", 2],
                ],
            );
            assert.notEqual(again[0]?.leaseToken, first[0]?.leaseToken);
            const stale = first.map((r) => ({
                id: r.id,
                leaseToken: r.leaseToken,
                outcome: "delivered" as const,
            }));
            assert.equal(await outbox.settle(stale, t0 + 101), 0, "stale tokens are fenced");
        },
    },
    {
        group: "outbox",
        outbox: true,
        name: "settle: delivered and dead are terminal, retry re-schedules with lastError",
        async run(s, { stream, clock }, subject) {
            const outbox = subject.outbox as OutboxStore<unknown>;
            const t0 = clock.now();
            await inTx(s, (tx) =>
                outbox.append(
                    tx,
                    stream,
                    ["ok", "retry", "dead"].map((m) => ({
                        id: randomUUID(),
                        envelope: envelope(m),
                    })),
                    t0,
                ),
            );
            const [ok, retry, dead] = await outbox.claim({
                stream,
                limit: 10,
                leaseMs: 100,
                now: t0,
            });
            assert.ok(ok && retry && dead);
            const applied = await outbox.settle(
                [
                    { id: ok.id, leaseToken: ok.leaseToken, outcome: "delivered" },
                    {
                        id: retry.id,
                        leaseToken: retry.leaseToken,
                        outcome: "retry",
                        availableAt: t0 + 50,
                        error: "broker down",
                    },
                    {
                        id: dead.id,
                        leaseToken: dead.leaseToken,
                        outcome: "dead",
                        error: "rejected",
                    },
                    { id: randomUUID(), leaseToken: ok.leaseToken, outcome: "delivered" },
                ],
                t0 + 1,
            );
            assert.equal(applied, 3);
            same(
                await outbox.claim({ stream, limit: 10, leaseMs: 100, now: t0 + 49 }),
                [],
                "retry not due yet",
            );
            const [redelivery, ...rest] = await outbox.claim({
                stream,
                limit: 10,
                leaseMs: 100,
                now: t0 + 10_000,
            });
            same(
                [
                    redelivery?.envelope.messageId,
                    redelivery?.attempts,
                    redelivery?.lastError,
                    redelivery?.availableAt,
                    rest,
                ],
                ["retry", 2, "broker down", t0 + 50, []],
            );
            assert.equal(
                await outbox.settle(
                    [{ id: ok.id, leaseToken: ok.leaseToken, outcome: "delivered" }],
                    t0 + 2,
                ),
                0,
                "terminal records ignore settlements",
            );
        },
    },
];

export const CONFORMANCE_CASES: readonly ConformanceCase[] = CASES.map((c) => ({
    group: c.group,
    name: c.name,
    outbox: c.outbox ?? false,
    run: <TTx>(subject: ConformanceSubject<TTx>, context: ConformanceContext) => {
        const erased = subject as ConformanceSubject<unknown>;
        return c.run(erased.storage, context, erased);
    },
}));
