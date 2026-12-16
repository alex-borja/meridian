import { MeridianError, NonRetryableError } from "@meridian/core";
import { describe, expect, expectTypeOf, it } from "vitest";
import { canonicalLockKeys, defineEvent, sequenceKey, type EventPayloadOf } from "../src/index.js";
import { passthrough } from "./helpers.js";

type Order = { id: string; v: number; seq: number; deleted?: boolean; at?: string };
const schema = passthrough<Order>();
const entity = (p: Order) => ({ type: "order", id: p.id });

function code(fn: () => unknown): string | undefined {
    try {
        fn();
    } catch (error) {
        return error instanceof MeridianError ? error.code : "OTHER";
    }
    return undefined;
}

describe("defineEvent", () => {
    it("infers the payload type from the schema output", () => {
        const def = defineEvent({
            type: "order.updated",
            schema,
            mode: "state",
            entity,
            version: (p) => p.v,
        });
        expectTypeOf<EventPayloadOf<typeof def>>().toEqualTypeOf<Order>();
        expectTypeOf(def.type).toEqualTypeOf<"order.updated">();
        expect(def.aspect).toBe("default");
    });

    it.each([
        [
            "ordered without entity",
            () => defineEvent({ type: "x", schema, mode: "ordered", sequence: (p) => p.seq }),
        ],
        [
            "ordered without sequence",
            () => defineEvent({ type: "x", schema, mode: "ordered", entity }),
        ],
        [
            "entity and entities",
            () =>
                defineEvent({
                    type: "x",
                    schema,
                    mode: "state",
                    entity,
                    entities: (p) => [entity(p)],
                }),
        ],
        ["state without entity", () => defineEvent({ type: "x", schema, mode: "state" })],
        [
            "upcast without schemaVersion",
            () => defineEvent({ type: "x", schema, mode: "idempotent", upcast: (raw) => raw }),
        ],
        [
            "bad schemaVersion",
            () => defineEvent({ type: "x", schema, mode: "idempotent", schemaVersion: 0 }),
        ],
        [
            "aspect with ':'",
            () => defineEvent({ type: "x", schema, mode: "state", entity, aspect: "a:b" }),
        ],
        ["empty type", () => defineEvent({ type: "", schema, mode: "idempotent" })],
    ])("fails fast: %s", (_name, fn) => {
        expect(code(fn)).toBe("INVALID_EVENT_DEFINITION");
    });

    it("extracts facts with sorted, deduplicated entity keys and envelope occurredAt fallback", () => {
        const def = defineEvent({
            type: "transfer",
            schema,
            mode: "state",
            entities: (p) => [
                { type: "acct", id: "b" },
                { type: "acct", id: p.id },
                { type: "acct", id: "b" },
            ],
            operation: (p) => (p.deleted ? "delete" : "upsert"),
        });
        const facts = def.facts(
            { id: "a", v: 1, seq: 1, deleted: true },
            {
                messageId: "m",
                type: "transfer",
                payload: {},
                occurredAt: "2026-01-01T00:00:00.000Z",
            },
        );
        expect(facts.entityKeys).toEqual(["acct:a", "acct:b"]);
        expect(facts.operation).toBe("delete");
        expect(facts.occurredAtMs).toBe(Date.parse("2026-01-01T00:00:00.000Z"));
    });

    it("rejects bad extractor output as NonRetryableError (poison)", () => {
        const def = defineEvent({ type: "x", schema, mode: "state", entity, version: () => 1.5 });
        expect(() =>
            def.facts({ id: "a", v: 1, seq: 1 }, { messageId: "m", type: "x", payload: {} }),
        ).toThrow(NonRetryableError);
        const badEntity = defineEvent({
            type: "y",
            schema,
            mode: "state",
            entity: () => ({ type: "a:b", id: "1" }),
        });
        expect(
            code(() =>
                badEntity.facts(
                    { id: "a", v: 1, seq: 1 },
                    { messageId: "m", type: "y", payload: {} },
                ),
            ),
        ).toBe("INVALID_EVENT_FACTS");
    });

    it("upcast is identity without an upcaster and delegates otherwise", async () => {
        const plain = defineEvent({ type: "x", schema, mode: "idempotent" });
        expect(await plain.upcast({ a: 1 }, 1)).toEqual({ a: 1 });
        const up = defineEvent({
            type: "y",
            schema,
            mode: "idempotent",
            schemaVersion: 2,
            upcast: async (raw, from) => ({ raw, from }),
        });
        expect(up.hasUpcast).toBe(true);
        expect(await up.upcast("r", 1)).toEqual({ raw: "r", from: 1 });
    });

    it("key helpers are canonical", () => {
        expect(sequenceKey("order:1", "status", 4)).toBe("order:1#seq:status:4");
        expect(canonicalLockKeys("svc", ["order:2", "acct:9", "order:2"])).toEqual([
            "svc:acct:9",
            "svc:order:2",
        ]);
    });
});
