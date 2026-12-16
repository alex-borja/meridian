import { defineEvent, type EventEnvelope } from "@meridian/events";
import { assertConverges } from "@meridian/testing";
import { describe, expect, it } from "vitest";
import { accept } from "./schema.js";

// Multi-entity transfers: each account's postings form a contiguous sequence (`ordered`), so the
// running balance on every statement line is order-sensitive; settlements lock both accounts.
type Posting = { account: string; seq: number; cents: number; transfer?: string };
const posting = defineEvent({
    type: "account.posting",
    mode: "ordered",
    aspect: "statement",
    schema: accept<Posting>(),
    entity: (p) => ({ type: "account", id: p.account }),
    sequence: (p) => p.seq,
});
type Settled = { transfer: string; from: string; to: string };
const settled = defineEvent({
    type: "transfer.settled",
    mode: "idempotent",
    schema: accept<Settled>(),
    entities: (p) => [
        { type: "account", id: p.from },
        { type: "account", id: p.to },
    ],
});

const post = (account: string, seq: number, cents: number, transfer?: string): EventEnvelope => ({
    messageId: `${account}#${seq}`,
    type: "account.posting",
    payload: { account, seq, cents, ...(transfer ? { transfer } : {}) },
});

describe("chaos: multi-entity transfer with contiguous sequences + concurrent locking (ordered)", () => {
    it("statements (seq, delta, running balance) are identical in all 720 orders, 3 deliveries in flight", async () => {
        const report = await assertConverges({
            engineFactory: ({ createEngine }) => {
                const statements = new Map<string, [number, number, number][]>();
                const settlements = new Set<string>();
                const engine = createEngine()
                    .handle(posting, (p, ctx) =>
                        ctx.tx.onCommit(() => {
                            const lines = statements.get(p.account) ?? [];
                            const balance = (lines[lines.length - 1]?.[2] ?? 0) + p.cents;
                            statements.set(p.account, [...lines, [p.seq, p.cents, balance]]);
                        }),
                    )
                    .handle(settled, (p, ctx) =>
                        ctx.tx.onCommit(() => settlements.add(`${p.transfer}:${p.from}->${p.to}`)),
                    );
                return { engine, statements, settlements };
            },
            events: [
                post("A", 1, 10_000),
                post("A", 2, -3_000, "t1"),
                post("B", 1, 3_000, "t1"),
                post("A", 3, -2_000, "t2"),
                post("B", 2, 2_000, "t2"),
                {
                    messageId: "settle-t1",
                    type: "transfer.settled",
                    payload: { transfer: "t1", from: "A", to: "B" },
                },
            ],
            mode: "exhaustive",
            faults: { concurrency: 3 },
            snapshot: ({ statements, settlements }) => ({ statements, settlements }),
        });
        expect(report.runs).toBe(720);
        expect(report.faults.parallel).toBeGreaterThan(0);
        expect(report.baseline.state).toEqual({
            settlements: ["t1:A->B"],
            statements: {
                A: [
                    [1, 10_000, 10_000],
                    [2, -3_000, 7_000],
                    [3, -2_000, 5_000],
                ],
                B: [
                    [1, 3_000, 3_000],
                    [2, 2_000, 5_000],
                ],
            },
        });
    });
});
