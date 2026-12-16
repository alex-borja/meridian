import { defineEvent, type EventEnvelope } from "@meridian/events";
import { assertConverges, type ChaosContext } from "@meridian/testing";
import { describe, expect, it } from "vitest";
import { accept } from "./schema.js";

// Entity CRUD projection: producer `version` orders mutations (immune to clock skew), deletes win
// via tombstones, and entities without versions fall back to `occurredAt`.
type UserChange = { id: string; version?: number; name?: string; op: "upsert" | "delete" };
const userChanged = defineEvent({
    type: "user.changed",
    mode: "state",
    schema: accept<UserChange>(),
    entity: (p) => ({ type: "user", id: p.id }),
    version: (p) => p.version ?? 0,
    operation: (p) => p.op,
});
const contactChanged = defineEvent({
    type: "contact.changed",
    mode: "state",
    schema: accept<UserChange>(),
    entity: (p) => ({ type: "contact", id: p.id }),
    operation: (p) => p.op,
});

const T = Date.parse("2026-03-01T12:00:00.000Z");
const user = (
    m: string,
    id: string,
    version: number,
    op: "upsert" | "delete",
    name: string | undefined,
    skewMs: number,
): EventEnvelope => ({
    messageId: m,
    type: "user.changed",
    payload: { id, version, op, ...(name ? { name } : {}) },
    occurredAt: new Date(T + skewMs).toISOString(),
});
const contact = (
    m: string,
    id: string,
    op: "upsert" | "delete",
    name: string | undefined,
    atMs: number,
): EventEnvelope => ({
    messageId: m,
    type: "contact.changed",
    payload: { id, op, ...(name ? { name } : {}) },
    occurredAt: T + atMs,
});

function projection({ createEngine }: ChaosContext) {
    const rows = new Map<string, string>();
    const engine = createEngine();
    for (const definition of [userChanged, contactChanged]) {
        engine.handle(definition, (p, ctx) =>
            ctx.tx.onCommit(() =>
                p.op === "delete"
                    ? rows.delete(`${definition.type}:${p.id}`)
                    : rows.set(`${definition.type}:${p.id}`, p.name ?? ""),
            ),
        );
    }
    return { engine, rows };
}

describe("chaos: entity CRUD projection with out-of-order deletes & clock skew (state)", () => {
    it("versions beat skewed clocks and a delete is never resurrected by a stale upsert", async () => {
        const report = await assertConverges({
            engineFactory: projection,
            events: [
                user("u1-v1", "u1", 1, "upsert", "Ada", 0),
                user("u1-v2", "u1", 2, "upsert", "Ada L.", -300_000), // producer clock 5 min behind
                user("u1-v3", "u1", 3, "delete", undefined, -600_000),
                user("u2-v1", "u2", 1, "upsert", "Grace", 60_000),
                user("u2-v2", "u2", 2, "upsert", "Grace H.", -60_000),
            ],
            mode: "exhaustive",
            snapshot: ({ rows }) => rows,
        });
        expect(report.runs).toBe(120);
        expect(report.baseline.state).toEqual({ "user.changed:u2": "Grace H." });
    });

    it("unversioned entities fall back to occurredAt; same-ms delete vs upsert converges to deleted", async () => {
        const report = await assertConverges({
            engineFactory: projection,
            events: [
                contact("c1-a", "c1", "upsert", "first", 100),
                contact("c1-b", "c1", "upsert", "second", 200),
                contact("c1-del", "c1", "delete", undefined, 200),
                contact("c2-a", "c2", "upsert", "old", 100),
                contact("c2-b", "c2", "upsert", "new", 300),
                user("u3-v7", "u3", 7, "upsert", "Linus", 0),
                user("u3-v8", "u3", 8, "upsert", "Linus T.", -1),
            ],
            mode: "seeded",
            runs: 300,
            snapshot: ({ rows }) => rows,
        });
        expect(report.baseline.state).toEqual({
            "contact.changed:c2": "new",
            "user.changed:u3": "Linus T.",
        });
    });
});
