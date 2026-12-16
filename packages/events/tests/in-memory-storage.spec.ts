import { describe, expect, it } from "vitest";
import { canonicalLockKeys, createInMemoryStorage, type EventEnvelope } from "../src/index.js";

const env = (messageId: string, payload: unknown = { a: 1 }): EventEnvelope => ({
    messageId,
    type: "t",
    payload,
});
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

describe("InMemoryStorage transactions", () => {
    it("rollback discards inbox, watermark, tombstone and fulfillment writes", async () => {
        const s = createInMemoryStorage();
        await expect(
            s.transactions.withTransaction(async (tx) => {
                expect(await s.inbox.claim(tx, "c", "m1")).toBe(true);
                expect(await s.inbox.claim(tx, "c", "m1")).toBe(false); // read-your-writes
                await s.watermarks.put(
                    tx,
                    { consumerId: "c", entityKey: "o:1", aspect: "default" },
                    { version: 1, messageId: "m1" },
                );
                await s.tombstones.put(tx, "c", "o:1", { version: 1, messageId: "m1" });
                await s.deferrals.fulfill(tx, "c", ["k"]);
                throw new Error("boom");
            }),
        ).rejects.toThrow("boom");
        const dump = s.dump();
        expect([dump.inbox, dump.watermarks, dump.tombstones, dump.fulfillments]).toEqual([
            [],
            [],
            [],
            [],
        ]);
        expect(await s.transactions.withTransaction((tx) => s.inbox.claim(tx, "c", "m1"))).toBe(
            true,
        );
        expect(await s.transactions.withTransaction((tx) => s.inbox.claim(tx, "c", "m1"))).toBe(
            false,
        );
    });

    it("uncommitted writes are invisible to other txs and closed txs reject use", async () => {
        const s = createInMemoryStorage();
        const ref = { consumerId: "c", entityKey: "o:1", aspect: "default" };
        let leaked: Parameters<Parameters<typeof s.transactions.withTransaction>[0]>[0] | undefined;
        await s.transactions.withTransaction(async (tx) => {
            leaked = tx;
            await s.watermarks.put(tx, ref, { version: 1, messageId: "m" });
            const seen = await s.transactions.withTransaction((other) =>
                s.watermarks.get(other, ref),
            );
            expect(seen).toBeUndefined();
        });
        expect(s.dump().watermarks).toHaveLength(1);
        await expect(
            leaked ? s.watermarks.get(leaked, ref) : Promise.resolve(),
        ).rejects.toMatchObject({ code: "TX_CLOSED" });
    });

    it("concurrent inbox claims of one message: second waits, then sees the commit", async () => {
        const s = createInMemoryStorage();
        let release!: () => void;
        const gate = new Promise<void>((r) => (release = r));
        const first = s.transactions.withTransaction(async (tx) => {
            const claimed = await s.inbox.claim(tx, "c", "m");
            await gate;
            return claimed;
        });
        await tick();
        const second = s.transactions.withTransaction((tx) => s.inbox.claim(tx, "c", "m"));
        await tick();
        release();
        expect([await first, await second]).toEqual([true, false]);
    });

    it("canonical lock ordering serializes overlapping txs without deadlock", async () => {
        const s = createInMemoryStorage();
        const log: string[] = [];
        const work = (name: string, entities: string[]) =>
            s.transactions.withTransaction(async (tx) => {
                await s.locks.lockAll(tx, canonicalLockKeys("c", entities));
                log.push(`${name}:start`);
                await tick();
                await tick();
                log.push(`${name}:end`);
            });
        await Promise.all([
            work("A", ["o:1", "o:2", "o:3"]),
            work("B", ["o:3", "o:2"]),
            work("C", ["o:9"]),
        ]);
        const [first, second] =
            log.indexOf("A:start") < log.indexOf("B:start") ? ["A", "B"] : ["B", "A"];
        expect(log.indexOf(`${first}:end`)).toBeLessThan(log.indexOf(`${second}:start`)); // no overlap
        expect(log.indexOf("C:start")).toBeLessThan(log.indexOf(`${first}:end`)); // disjoint keys run concurrently
    });
});

describe("InMemoryDeferralStore", () => {
    it("lease fencing: stale tokens affect nothing; expired leases are recovered", async () => {
        let now = 1_000;
        const s = createInMemoryStorage({ now: () => now });
        const { record } = await s.deferrals.schedule({ consumerId: "c", envelope: env("m1") });
        expect(record.state).toBe("PENDING");
        const [first] = await s.deferrals.claim({ consumerId: "c", limit: 10, leaseMs: 100, now });
        expect(first?.state).toBe("CLAIMED");
        expect(
            await s.deferrals.claim({ consumerId: "c", limit: 10, leaseMs: 100, now: now + 50 }),
        ).toEqual([]);
        now += 150;
        const [second] = await s.deferrals.claim({ consumerId: "c", limit: 10, leaseMs: 100, now });
        expect(second?.id).toBe(record.id);
        expect(second?.attempts).toBe(2);
        expect(second?.leaseToken).not.toBe(first?.leaseToken);
        const stale = first?.leaseToken ?? "";
        expect(await s.deferrals.complete(record.id, stale)).toBe(false);
        expect(await s.deferrals.reschedule(record.id, stale, { availableAt: now })).toBe(false);
        expect(await s.deferrals.dead(record.id, stale, "x")).toBe(false);
        expect(
            await s.deferrals.reschedule(record.id, second?.leaseToken ?? "", {
                availableAt: now + 10,
                error: "e",
            }),
        ).toBe(true);
        expect((await s.deferrals.get(record.id))?.state).toBe("PENDING");
        const [third] = await s.deferrals.claim({
            consumerId: "c",
            limit: 10,
            leaseMs: 100,
            now: now + 10,
        });
        expect(await s.deferrals.complete(record.id, third?.leaseToken ?? "")).toBe(true);
        expect(await s.deferrals.get(record.id)).toBeUndefined();
    });

    it("schedule is idempotent per (consumer, messageId) and stores a JSON-serialized raw envelope", async () => {
        const s = createInMemoryStorage();
        const at = new Date("2026-01-01T00:00:00.000Z");
        const a = await s.deferrals.schedule({
            consumerId: "c",
            envelope: { ...env("m"), occurredAt: at, schemaVersion: 1 },
        });
        const b = await s.deferrals.schedule({
            consumerId: "c",
            envelope: env("m"),
            waitingFor: "k",
        });
        expect([a.created, b.created, b.record.id]).toEqual([true, false, a.record.id]);
        expect(a.record.envelope.occurredAt).toBe(at.toISOString());
        expect(a.record.schemaVersion).toBe(1);
    });

    it("fulfill wakes PARKED on commit only; isFulfilled; late schedule on fulfilled key is PENDING", async () => {
        const s = createInMemoryStorage();
        const { record } = await s.deferrals.schedule({
            consumerId: "c",
            envelope: env("m2"),
            waitingFor: "o:1#seq:default:1",
        });
        const other = await s.deferrals.schedule({
            consumerId: "c",
            envelope: env("m3"),
            waitingFor: "other",
        });
        expect(record.state).toBe("PARKED");
        await s.transactions
            .withTransaction(async (tx) => {
                await s.deferrals.fulfill(tx, "c", ["o:1#seq:default:1"]);
                throw new Error("rollback");
            })
            .catch(() => undefined);
        expect((await s.deferrals.get(record.id))?.state).toBe("PARKED");
        expect(await s.deferrals.isFulfilled("c", "o:1#seq:default:1")).toBe(false);
        const woken = await s.transactions.withTransaction((tx) =>
            s.deferrals.fulfill(tx, "c", ["o:1#seq:default:1"]),
        );
        expect(woken).toBe(1);
        expect((await s.deferrals.get(record.id))?.state).toBe("PENDING");
        expect((await s.deferrals.get(other.record.id))?.state).toBe("PARKED");
        expect(await s.deferrals.isFulfilled("c", "o:1#seq:default:1")).toBe(true);
        expect(await s.deferrals.isFulfilled("other-consumer", "o:1#seq:default:1")).toBe(false);
        const late = await s.deferrals.schedule({
            consumerId: "c",
            envelope: env("m4"),
            waitingFor: "o:1#seq:default:1",
        });
        expect(late.record.state).toBe("PENDING");
    });
});

describe("InMemoryDeadLetterStore", () => {
    it("dedups on (consumer, messageId) counting occurrences and paginates", async () => {
        let now = 1;
        const s = createInMemoryStorage({ now: () => now });
        const first = await s.deadLetters.upsert({
            consumerId: "c",
            envelope: env("m1"),
            reason: "poison",
            error: "e1",
        });
        now = 5;
        const again = await s.deadLetters.upsert({
            consumerId: "c",
            envelope: env("m1"),
            reason: "poison",
            error: "e2",
        });
        expect(again).toMatchObject({
            id: first.id,
            occurrences: 2,
            lastError: "e2",
            firstSeenAt: 1,
            lastSeenAt: 5,
        });
        await s.deadLetters.upsert({ consumerId: "c", envelope: env("m2"), reason: "x" });
        await s.deadLetters.upsert({ consumerId: "other", envelope: env("m1"), reason: "x" });
        const page1 = await s.deadLetters.list({ consumerId: "c", limit: 1 });
        expect(page1.items.map((r) => r.messageId)).toEqual(["m1"]);
        const page2 = await s.deadLetters.list({
            consumerId: "c",
            limit: 1,
            ...(page1.nextCursor ? { cursor: page1.nextCursor } : {}),
        });
        expect([page2.items.map((r) => r.messageId), page2.nextCursor]).toEqual([
            ["m2"],
            undefined,
        ]);
        expect(await s.deadLetters.markReplayed(first.id)).toBe(true);
        expect((await s.deadLetters.get(first.id))?.replayedAt).toBe(5);
        expect(await s.deadLetters.delete(first.id)).toBe(true);
        expect(await s.deadLetters.get(first.id)).toBeUndefined();
    });
});

describe("InMemoryWakeNotifier", () => {
    it("delivers to subscribers, isolates listener errors, honours unsubscribe", async () => {
        const s = createInMemoryStorage();
        const got: string[] = [];
        await s.notifier.subscribe("ch", () => {
            throw new Error("bad listener");
        });
        const off = await s.notifier.subscribe("ch", (c) => void got.push(c));
        await s.notifier.notify("ch");
        await off();
        await s.notifier.notify("ch");
        expect(got).toEqual(["ch"]);
    });
});
