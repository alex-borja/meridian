import { NonRetryableError } from "@meridian/core";
import { describe, expect, it } from "vitest";
import { createEventEngine, createInMemoryStorage, defineEvent } from "../src/index.js";
import { env, fixture, objectSchema } from "./engine-helpers.js";

type User = { id: string; name?: string; v?: number; op?: "upsert" | "delete"; at?: number };
const userEvent = defineEvent({
    type: "user.changed",
    mode: "state",
    schema: objectSchema<User>(),
    entity: (p) => ({ type: "user", id: p.id }),
    occurredAt: (p) => p.at ?? 0,
    operation: (p) => p.op ?? "upsert",
});
const versioned = defineEvent({
    type: "user.versioned",
    mode: "state",
    schema: objectSchema<User>(),
    entity: (p) => ({ type: "user", id: p.id }),
    version: (p) => p.v ?? 0,
    occurredAt: (p) => p.at ?? 0,
});

describe("createEventEngine: options & registration", () => {
    it("validates consumerId", () => {
        const storage = createInMemoryStorage();
        expect(() => createEventEngine({ consumerId: "", storage })).toThrow(/consumerId/);
        expect(() => createEventEngine({ consumerId: "a:b", storage })).toThrow(/consumerId/);
    });

    it("rejects duplicate handler registration", () => {
        const { engine } = fixture();
        engine.handle(userEvent, () => undefined);
        expect(() => engine.handle(userEvent, () => undefined)).toThrow(/already registered/);
    });
});

describe("EventEngine.process", () => {
    it("applies once; redelivery is duplicate", async () => {
        const { engine, db } = fixture();
        engine.handle(userEvent, (p, ctx) => ctx.tx.onCommit(() => db.set(p.id, p.name)));
        expect(
            (await engine.process(env("user.changed", "m1", { id: "1", name: "a", at: 1 }))).status,
        ).toBe("applied");
        expect(
            (await engine.process(env("user.changed", "m1", { id: "1", name: "a", at: 1 }))).status,
        ).toBe("duplicate");
        expect(db.get("1")).toBe("a");
    });

    it("skip decisions commit the inbox claim; handler errors roll it back", async () => {
        const { engine, storage } = fixture();
        let fail = true;
        engine.handle(userEvent, () => {
            if (fail) throw new Error("db down");
        });
        expect((await engine.process(env("user.changed", "m1", { id: "1", at: 5 }))).status).toBe(
            "retryable_error",
        );
        expect(storage.dump().inbox).toHaveLength(0);
        fail = false;
        expect((await engine.process(env("user.changed", "m1", { id: "1", at: 5 }))).status).toBe(
            "applied",
        );
        expect((await engine.process(env("user.changed", "m0", { id: "1", at: 4 }))).status).toBe(
            "stale_ignored",
        );
        expect(
            storage
                .dump()
                .inbox.map((r) => r.messageId)
                .sort(),
        ).toEqual(["m0", "m1"]);
    });

    it("same-ms delete vs upsert converges to deleted in both orders (delete-wins)", async () => {
        for (const order of [
            ["del", "up"],
            ["up", "del"],
        ] as const) {
            const { engine, db } = fixture();
            engine.handle(userEvent, (p, ctx) =>
                ctx.tx.onCommit(() => (p.op === "delete" ? db.delete(p.id) : db.set(p.id, p.name))),
            );
            const msgs = {
                del: env("user.changed", "d", { id: "1", op: "delete", at: 100 }),
                up: env("user.changed", "u", { id: "1", name: "x", at: 100 }),
            };
            const statuses = [];
            for (const key of order) statuses.push((await engine.process(msgs[key])).status);
            expect(db.has("1")).toBe(false);
            expect(statuses).toEqual(
                order[0] === "del" ? ["applied", "tombstoned"] : ["applied", "applied"],
            );
        }
    });

    it("version beats clock skew", async () => {
        const { engine, db } = fixture();
        engine.handle(versioned, (p, ctx) => ctx.tx.onCommit(() => db.set(p.id, p.name)));
        expect(
            (
                await engine.process(
                    env("user.versioned", "v2", { id: "1", name: "two", v: 2, at: 10 }),
                )
            ).status,
        ).toBe("applied");
        expect(
            (
                await engine.process(
                    env("user.versioned", "v1", { id: "1", name: "one", v: 1, at: 99_999 }),
                )
            ).status,
        ).toBe("stale_ignored");
        expect(db.get("1")).toBe("two");
    });

    it("multi-entity [a,b] and [b,a] concurrently both finish (canonical lock order)", async () => {
        type Link = { id: string; ids: string[] };
        const link = defineEvent({
            type: "link",
            mode: "state",
            schema: objectSchema<Link>(),
            entities: (p) => p.ids.map((id) => ({ type: "node", id })),
            occurredAt: () => 1,
        });
        const { engine } = fixture();
        const seen: string[] = [];
        engine.handle(link, async (p) => {
            await new Promise((r) => setTimeout(r, 5));
            seen.push(p.id);
        });
        const results = await Promise.all([
            engine.process(env("link", "x", { id: "x", ids: ["a", "b"] })),
            engine.process(env("link", "y", { id: "y", ids: ["b", "a"] }), {}),
        ]);
        expect(results.map((r) => r.status).sort()).toEqual(["applied", "stale_ignored"]);
        expect(seen).toHaveLength(1);
    });

    it("missing messageId is rejected (non-retryable), observed, and never stored", async () => {
        const decisions: string[] = [];
        const counters: string[] = [];
        const { engine } = fixture({
            hooks: { onDecision: (r) => void decisions.push(r.status) },
            telemetry: {
                counter: (name, _n, attrs) =>
                    void counters.push(`${name}:${String(attrs?.["status"])}`),
                histogram: () => undefined,
            },
        });
        engine.handle(userEvent, () => undefined);
        const result = await engine.process(
            env("user.changed", "", { id: "1", name: "a", at: 1 }),
            { attempt: 99 },
        );
        expect(result.status).toBe("rejected");
        expect(result.error).toBeInstanceOf(NonRetryableError);
        expect((result.error as NonRetryableError).code).toBe("INVALID_ENVELOPE");
        expect(decisions).toEqual(["rejected"]);
        expect(counters).toContain("meridian.events.dispatch:rejected");
        expect((await engine.deadLetters.list({ limit: 10 })).items).toHaveLength(0);
    });

    it("invalid payload is dead-lettered with the RAW envelope", async () => {
        const { engine, storage } = fixture();
        engine.handle(userEvent, () => undefined);
        const result = await engine.process(env("user.changed", "bad", { nope: true }));
        expect(result.status).toBe("dead_lettered");
        expect(storage.dump().deadLetters[0]?.envelope.payload).toEqual({ nope: true });
        expect(storage.dump().inbox).toHaveLength(0);
    });

    it("retryable failure dead-letters once the attempt budget is exhausted", async () => {
        const { engine } = fixture({ retry: { maxAttempts: 3 } });
        engine.handle(userEvent, () => {
            throw new Error("flaky");
        });
        expect(
            (await engine.process(env("user.changed", "m", { id: "1" }), { attempt: 2 })).status,
        ).toBe("retryable_error");
        expect(
            (await engine.process(env("user.changed", "m", { id: "1" }), { attempt: 3 })).status,
        ).toBe("dead_lettered");
    });

    it.each([
        ["dead_letter", "dead_lettered", 1],
        ["retryable_error", "retryable_error", 0],
        ["ignore", "ignored", 0],
    ] as const)("unknown event policy %s => %s", async (policy, status, dlq) => {
        const { engine, storage } = fixture({ unknownEventPolicy: policy });
        expect((await engine.process(env("nope", "m", {}))).status).toBe(status);
        expect(storage.dump().deadLetters).toHaveLength(dlq);
    });

    it("processBatch preserves order and isolates failures", async () => {
        const { engine } = fixture();
        engine.handle(userEvent, (p) => {
            if (p.name === "boom") throw new Error("boom");
        });
        const results = await engine.processBatch(
            [
                env("user.changed", "1", { id: "1", at: 1 }),
                env("user.changed", "2", { bad: 1 }),
                env("user.changed", "3", { id: "3", name: "boom", at: 1 }),
                env("user.changed", "4", { id: "4", at: 1 }),
            ],
            { concurrency: 3 },
        );
        expect(results.map((r) => [r.messageId, r.status])).toEqual([
            ["1", "applied"],
            ["2", "dead_lettered"],
            ["3", "retryable_error"],
            ["4", "applied"],
        ]);
    });
});
