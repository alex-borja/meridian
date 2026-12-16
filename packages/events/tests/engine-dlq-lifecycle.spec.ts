import { NonRetryableError } from "@meridian/core";
import { describe, expect, it } from "vitest";
import { defineEvent, type DispatchResult } from "../src/index.js";
import { env, fixture, objectSchema } from "./engine-helpers.js";

type Item = { id: string; label?: string };
const item = defineEvent({
    type: "item",
    mode: "idempotent",
    schema: objectSchema<Item>(),
    schemaVersion: 2,
    upcast: (raw) => ({ ...(raw as Item), label: `${(raw as Item).label ?? ""}+` }),
});

describe("dead-letter API", () => {
    it("replay upcasts exactly once, applies, and marks replayed", async () => {
        const { engine, storage } = fixture();
        let poison = true;
        const labels: string[] = [];
        engine.handle(item, (p) => {
            if (poison) throw new NonRetryableError("bug");
            labels.push(p.label ?? "");
        });
        expect(
            (await engine.process(env("item", "m1", { id: "1", label: "x" }, { schemaVersion: 1 })))
                .status,
        ).toBe("dead_lettered");
        expect(
            (await engine.process(env("item", "m1", { id: "1", label: "x" }, { schemaVersion: 1 })))
                .status,
        ).toBe("dead_lettered");
        const [record] = (await engine.deadLetters.list()).items;
        expect(record).toMatchObject({
            occurrences: 2,
            envelope: { payload: { id: "1", label: "x" } },
        });
        poison = false;
        expect((await engine.deadLetters.replay(record?.id ?? "")).status).toBe("applied");
        expect(labels).toEqual(["x+"]);
        expect((await engine.deadLetters.get(record?.id ?? ""))?.replayedAt).toBeDefined();
        expect(storage.dump().inbox).toHaveLength(1);
    });

    it("replayBatch isolates per-item failures and never aborts", async () => {
        const { engine } = fixture();
        let poison = true;
        engine.handle(item, (p) => {
            if (poison || p.id === "2") throw new NonRetryableError("bug");
        });
        for (const id of ["1", "2", "3"]) await engine.process(env("item", `m${id}`, { id }));
        const byMessage = new Map(
            (await engine.deadLetters.list()).items.map((r) => [r.messageId, r.id]),
        );
        const ids = ["m1", "m2", "m3"].map((m) => byMessage.get(m));
        poison = false;
        const results = await engine.deadLetters.replayBatch({
            ids: [ids[0] ?? "", "missing", ids[1] ?? "", ids[2] ?? ""],
        });
        expect(results.map((r) => r.result.status)).toEqual([
            "applied",
            "retryable_error",
            "dead_lettered",
            "applied",
        ]);
        const again = await engine.deadLetters.replayBatch();
        expect(again.map((r) => r.result.status)).toEqual(["dead_lettered"]);
    });
});

describe("hooks & lifecycle", () => {
    it("hook exceptions never change results or committed state", async () => {
        const errors: string[] = [];
        const logger = {
            debug: () => undefined,
            info: () => undefined,
            warn: () => undefined,
            error: (m: string) => void errors.push(m),
        };
        const boom = () => {
            throw new Error("hook");
        };
        const { engine, storage, db } = fixture({
            logger,
            hooks: {
                onDecision: boom,
                onError: boom,
                onDeferred: boom,
                onDeadLetter: async () => Promise.reject(new Error("x")),
            },
        });
        engine.handle(item, (p, ctx) => {
            if (p.label === "bad") throw new NonRetryableError("poison");
            ctx.tx.onCommit(() => db.set(p.id, true));
        });
        expect(
            (await engine.process(env("item", "m1", { id: "1" }, { schemaVersion: 2 }))).status,
        ).toBe("applied");
        expect(
            (
                await engine.process(
                    env("item", "m2", { id: "2", label: "bad" }, { schemaVersion: 2 }),
                )
            ).status,
        ).toBe("dead_lettered");
        expect(db.get("1")).toBe(true);
        expect(storage.dump().inbox).toHaveLength(1);
        expect(errors.filter((m) => m.includes("hook threw")).length).toBeGreaterThanOrEqual(4);
    });

    it("hooks receive final decisions", async () => {
        const seen: DispatchResult[] = [];
        const { engine } = fixture({ hooks: { onDecision: (r) => void seen.push(r) } });
        engine.handle(item, () => undefined);
        await engine.process(env("item", "a", { id: "1" }, { schemaVersion: 2 }));
        await engine.process(env("item", "a", { id: "1" }, { schemaVersion: 2 }));
        expect(seen.map((r) => r.status)).toEqual(["applied", "duplicate"]);
    });

    it("stop() is idempotent, closes the notifier and forbids restart", async () => {
        const { engine, storage } = fixture();
        expect(engine.health().status).toBe("stopped");
        await engine.start();
        expect(engine.health().status).toBe("ok");
        await Promise.all([engine.stop(), engine.stop()]);
        await engine.stop();
        expect(engine.health()).toMatchObject({ status: "stopped", drainer: "stopped" });
        await expect(storage.notifier.subscribe("x", () => undefined)).rejects.toThrow(/closed/);
        await expect(engine.start()).rejects.toThrow(/cannot restart/);
    });

    it("schemaVersion newer than the definition is retryable, not poison", async () => {
        const { engine, storage } = fixture();
        engine.handle(item, () => undefined);
        expect(
            (await engine.process(env("item", "m", { id: "1" }, { schemaVersion: 3 }))).status,
        ).toBe("retryable_error");
        expect(storage.dump().deadLetters).toHaveLength(0);
    });
});
