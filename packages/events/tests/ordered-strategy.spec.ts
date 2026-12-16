import { describe, expect, it } from "vitest";
import { defineEvent, OrderedSequenceStrategy } from "../src/index.js";
import { harness, passthrough } from "./helpers.js";

type P = { id: string; n: number };
const common = {
    schema: passthrough<P>(),
    mode: "ordered" as const,
    entity: (p: P) => ({ type: "order", id: p.id }),
    sequence: (p: P) => p.n,
};
const status = defineEvent({ ...common, type: "order.status", aspect: "status" });
const items = defineEvent({ ...common, type: "order.items", aspect: "items" });

describe("OrderedSequenceStrategy", () => {
    it("gap defers waiting for #seq:<aspect>:<N-1>", async () => {
        const h = harness(new OrderedSequenceStrategy());
        expect(await h.run(status, { id: "1", n: 3 }, "m3")).toBe("defer:order:1#seq:status:2");
        expect(await h.run(status, { id: "1", n: 1 }, "m1")).toBe("applied");
        expect(await h.run(status, { id: "1", n: 2 }, "m2")).toBe("applied");
        expect(await h.run(status, { id: "1", n: 3 }, "m3")).toBe("applied");
        expect(h.fulfilled).toEqual([
            "order:1#seq:status:1",
            "order:1#seq:status:2",
            "order:1#seq:status:3",
        ]);
    });

    it("isolates aspects of the same entity", async () => {
        const h = harness(new OrderedSequenceStrategy());
        expect(await h.run(status, { id: "1", n: 1 }, "s1")).toBe("applied");
        expect(await h.run(items, { id: "1", n: 2 }, "i2")).toBe("defer:order:1#seq:items:1");
        expect(await h.run(items, { id: "1", n: 1 }, "i1")).toBe("applied");
    });

    it("sequence <= last is a duplicate", async () => {
        const h = harness(new OrderedSequenceStrategy());
        await h.run(status, { id: "1", n: 1 }, "a");
        await h.run(status, { id: "1", n: 2 }, "b");
        expect(await h.run(status, { id: "1", n: 1 }, "c")).toBe("duplicate");
        expect(await h.run(status, { id: "1", n: 2 }, "d")).toBe("duplicate");
    });

    it("honours a configurable startsAt", async () => {
        const h = harness(new OrderedSequenceStrategy({ startsAt: 0 }));
        expect(await h.run(status, { id: "1", n: 1 }, "a")).toBe("defer:order:1#seq:status:0");
        expect(await h.run(status, { id: "1", n: 0 }, "b")).toBe("applied");
    });
});
