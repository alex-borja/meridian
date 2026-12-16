import { defineEvent, type EventEnvelope } from "@meridian/events";
import { assertConverges, type ChaosContext } from "@meridian/testing";
import { describe, expect, it } from "vitest";
import { accept } from "./schema.js";

// Fintech ledger: additive deltas commute, so `idempotent` (dedupe by messageId) is the right contract.
type Delta = { account: string; cents: number };
const ledgerDelta = defineEvent({
    type: "ledger.delta",
    mode: "idempotent",
    schema: accept<Delta>(),
});

const delta = (id: string, account: string, cents: number): EventEnvelope => ({
    messageId: id,
    type: "ledger.delta",
    payload: { account, cents },
});

const ledger = {
    engineFactory: ({ createEngine }: ChaosContext) => {
        const balances = new Map<string, number>();
        const engine = createEngine().handle(ledgerDelta, (p, ctx) =>
            ctx.tx.onCommit(() =>
                balances.set(p.account, (balances.get(p.account) ?? 0) + p.cents),
            ),
        );
        return { engine, balances };
    },
    snapshot: ({ balances }: { balances: Map<string, number> }) => balances,
};

describe("chaos: fintech additive ledger (idempotent)", () => {
    it("every order of 5 deltas, with duplicates and crash-before-commit, nets the same balances", async () => {
        const report = await assertConverges({
            ...ledger,
            events: [
                delta("d1", "alice", 10_000),
                delta("d2", "alice", -2_500),
                delta("d3", "bob", 2_500),
                delta("d4", "bob", -100),
                delta("d5", "alice", 1),
            ],
            mode: "exhaustive",
        });
        expect(report.runs).toBe(120);
        expect(report.baseline.state).toEqual({ alice: 7_501, bob: 2_400 });
        expect(report.faults.crashes).toBeGreaterThan(0);
    });

    it("12 deltas across 3 accounts (12! orders): 300 seeded shuffles converge", async () => {
        const events = Array.from({ length: 12 }, (_, i) =>
            delta(
                `tx-${i}`,
                ["alice", "bob", "carol"][i % 3] ?? "alice",
                (i + 1) * (i % 2 ? -7 : 11),
            ),
        );
        const report = await assertConverges({ ...ledger, events, mode: "seeded", runs: 300 });
        expect(report.runs).toBe(300);
        expect(report.baseline.deadLettered).toEqual([]);
    });
});
