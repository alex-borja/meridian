import { describe, expect, it } from "vitest";
import { defineEvent, StateConvergenceStrategy } from "../src/index.js";
import { harness, passthrough } from "./helpers.js";

type P = { id: string; v?: number; op?: "upsert" | "delete" | "domain"; at?: number };
const base = {
    schema: passthrough<P>(),
    mode: "state" as const,
    entity: (p: P) => ({ type: "order", id: p.id }),
    operation: (p: P) => p.op ?? "upsert",
};
const byVersion = defineEvent({
    ...base,
    type: "order.v",
    version: (p) => p.v ?? 0,
    occurredAt: (p) => p.at ?? 0,
});
const byTime = defineEvent({ ...base, type: "order.t", occurredAt: (p) => p.at ?? 0 });

describe("StateConvergenceStrategy", () => {
    it.each([
        ["delete first", [{ op: "delete" }, { op: "upsert" }], ["applied", "tombstoned"]],
        ["upsert first", [{ op: "upsert" }, { op: "delete" }], ["applied", "applied"]],
    ] as const)("same-ms delete vs upsert: delete wins (%s)", async (_n, ops, expected) => {
        const h = harness(new StateConvergenceStrategy());
        const results = [];
        for (const [i, o] of ops.entries())
            results.push(await h.run(byTime, { id: "1", at: 1000, op: o.op }, `m${i}`));
        expect(results).toEqual(expected);
        expect(h.storage.dump().tombstones).toHaveLength(1);
    });

    it("version beats skewed occurredAt", async () => {
        const h = harness(new StateConvergenceStrategy());
        expect(await h.run(byVersion, { id: "1", v: 2, at: 1_000 }, "a")).toBe("applied");
        // v1 claims a much later timestamp (skewed clock) but is still older.
        expect(await h.run(byVersion, { id: "1", v: 1, at: 9_999_999 }, "b")).toBe("stale_ignored");
        expect(await h.run(byVersion, { id: "1", v: 3, at: 1 }, "c")).toBe("applied");
        expect(h.storage.dump().watermarks[0]?.position.version).toBe(3);
    });

    it("tombstone at V blocks upsert/domain <= V; newer upsert resurrects by default", async () => {
        const h = harness(new StateConvergenceStrategy());
        expect(await h.run(byVersion, { id: "1", v: 5, op: "delete" }, "d")).toBe("applied");
        expect(await h.run(byVersion, { id: "1", v: 5, op: "upsert" }, "u5")).toBe("tombstoned");
        expect(await h.run(byVersion, { id: "1", v: 4, op: "domain" }, "u4")).toBe("tombstoned");
        expect(await h.run(byVersion, { id: "1", v: 3, op: "delete" }, "d3")).toBe("stale_ignored");
        expect(await h.run(byVersion, { id: "1", v: 6, op: "upsert" }, "u6")).toBe("applied");
    });

    it("resurrect:false makes deletes permanent", async () => {
        const h = harness(new StateConvergenceStrategy({ resurrect: false }));
        await h.run(byVersion, { id: "1", v: 5, op: "delete" }, "d");
        expect(await h.run(byVersion, { id: "1", v: 9 }, "u9")).toBe("tombstoned");
    });

    it("ignores stale and equal-position upserts", async () => {
        const h = harness(new StateConvergenceStrategy());
        expect(await h.run(byTime, { id: "1", at: 200 }, "a")).toBe("applied");
        expect(await h.run(byTime, { id: "1", at: 100 }, "b")).toBe("stale_ignored");
        expect(await h.run(byTime, { id: "1", at: 200 }, "c")).toBe("stale_ignored");
    });

    it("multi-entity: all entities must pass", async () => {
        const multi = defineEvent({
            ...base,
            entity: undefined,
            type: "pair",
            version: (p) => p.v ?? 0,
            entities: (p) => [
                { type: "order", id: p.id },
                { type: "order", id: "shared" },
            ],
        });
        const h = harness(new StateConvergenceStrategy());
        expect(await h.run(byVersion, { id: "shared", v: 10 }, "s")).toBe("applied");
        expect(await h.run(multi, { id: "x", v: 5 }, "p1")).toBe("stale_ignored");
        expect(h.storage.dump().watermarks.map((w) => w.ref.entityKey)).toEqual(["order:shared"]);
        expect(await h.run(multi, { id: "x", v: 11 }, "p2")).toBe("applied");
    });
});
