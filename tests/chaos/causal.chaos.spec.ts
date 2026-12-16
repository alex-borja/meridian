import { defineEvent, type EventEnvelope } from "@meridian/events";
import { assertConverges } from "@meridian/testing";
import { describe, expect, it } from "vitest";
import { accept } from "./schema.js";

// Parent-child causal races: a child that arrives before its parent parks with `deferUntil` and is
// woken by the parent's `fulfill` (atomic with the parent's commit). Each level is `state` mode.
type Node = { id: string; parent?: string; name: string; version: number };
const node = (type: string) =>
    defineEvent({
        type,
        mode: "state",
        schema: accept<Node>(),
        entity: (p) => ({ type, id: p.id }),
        version: (p) => p.version,
    });
const orgChanged = node("org.changed");
const teamChanged = node("team.changed");
const memberChanged = node("member.changed");

const ev = (m: string, type: string, payload: Node): EventEnvelope => ({
    messageId: m,
    type,
    payload,
});

describe("chaos: parent-child causal races with deferUntil / fulfill (state + causal)", () => {
    it("org -> team -> member converge in every order (120 permutations), nothing stays parked", async () => {
        const report = await assertConverges({
            engineFactory: ({ createEngine }) => {
                const rows = new Map<string, { name: string; root: string | undefined }>();
                const engine = createEngine();
                for (const [definition, parentType] of [
                    [orgChanged, undefined],
                    [teamChanged, "org.changed"],
                    [memberChanged, "team.changed"],
                ] as const) {
                    engine.handle(definition, (p, ctx) => {
                        // Like an FK lookup: the row derives `root` from its parent's committed row.
                        const parentKey =
                            parentType && p.parent ? `${parentType}:${p.parent}` : undefined;
                        if (parentKey && !rows.has(parentKey))
                            ctx.deferUntil(parentKey, "parent not projected yet");
                        const root = parentKey ? rows.get(parentKey)?.root : p.id;
                        ctx.tx.onCommit(() =>
                            rows.set(`${definition.type}:${p.id}`, { name: p.name, root }),
                        );
                        ctx.fulfill(`${definition.type}:${p.id}`);
                    });
                }
                return { engine, rows };
            },
            events: [
                ev("org-1", "org.changed", { id: "acme", name: "Acme", version: 1 }),
                ev("org-2", "org.changed", { id: "acme", name: "Acme Inc.", version: 2 }),
                ev("team-1", "team.changed", {
                    id: "core",
                    parent: "acme",
                    name: "Core",
                    version: 1,
                }),
                ev("team-2", "team.changed", {
                    id: "core",
                    parent: "acme",
                    name: "Core Platform",
                    version: 2,
                }),
                ev("member-1", "member.changed", {
                    id: "ada",
                    parent: "core",
                    name: "Ada",
                    version: 1,
                }),
            ],
            mode: "exhaustive",
            snapshot: ({ rows }) => rows,
        });
        expect(report.baseline).toEqual({
            state: {
                "member.changed:ada": { name: "Ada", root: "acme" },
                "org.changed:acme": { name: "Acme Inc.", root: "acme" },
                "team.changed:core": { name: "Core Platform", root: "acme" },
            },
            deadLettered: [],
            parked: [],
        });
        expect(report.faults.drains).toBeGreaterThan(0);
    });
});
