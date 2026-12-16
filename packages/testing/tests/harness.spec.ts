import type { StandardSchemaV1 } from "@meridian/core";
import { defineEvent, type EventEnvelope } from "@meridian/events";
import { describe, expect, it } from "vitest";
import {
    assertConverges,
    type ChaosContext,
    canonicalize,
    ConvergenceError,
    createChaosHarness,
} from "../src/index.js";

function schema<T>(): StandardSchemaV1<unknown, T> {
    return {
        "~standard": { version: 1, vendor: "test", validate: (value) => ({ value: value as T }) },
    };
}

type Credit = { account: string; amount: number };
const credit = defineEvent({ type: "credit", mode: "idempotent", schema: schema<Credit>() });
type Named = { id: string; name: string; version: number };
const renamed = defineEvent({
    type: "renamed",
    mode: "state",
    schema: schema<Named>(),
    entity: (p) => ({ type: "user", id: p.id }),
    version: (p) => p.version,
});

const credits: EventEnvelope[] = [5, 7, 11, 13].map((amount, i) => ({
    messageId: `c${i}`,
    type: "credit",
    payload: { account: "a", amount },
}));

async function failure(promise: Promise<unknown>): Promise<ConvergenceError> {
    const error = await promise.then(
        () => undefined,
        (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(ConvergenceError);
    return error as ConvergenceError;
}

describe("assertConverges / createChaosHarness", () => {
    it("transactional additive consumer converges over all 24 permutations with injected faults", async () => {
        const report = await assertConverges({
            engineFactory: ({ createEngine }) => {
                const balances = new Map<string, number>();
                const engine = createEngine().handle(credit, (p, ctx) =>
                    ctx.tx.onCommit(() =>
                        balances.set(p.account, (balances.get(p.account) ?? 0) + p.amount),
                    ),
                );
                return { engine, balances };
            },
            events: credits,
            mode: "exhaustive",
            snapshot: ({ balances }) => balances,
        });
        expect(report).toMatchObject({
            mode: "exhaustive",
            runs: 24,
            baseline: { state: { a: 36 } },
        });
        expect(report.faults.duplicates).toBeGreaterThan(0);
        expect(report.faults.crashes).toBeGreaterThan(0);
        expect(report.faults.drains).toBeGreaterThan(0);
    });

    it("non-transactional side effects are caught by crash-before-commit redelivery", async () => {
        const error = await failure(
            assertConverges({
                engineFactory: ({ createEngine }) => {
                    const balances = new Map<string, number>();
                    const engine = createEngine().handle(credit, (p) => {
                        balances.set(p.account, (balances.get(p.account) ?? 0) + p.amount); // BUG: not tx-bound
                    });
                    return { engine, balances };
                },
                events: credits,
                faults: { crashes: 1, duplicates: 0, drains: 0 },
                snapshot: ({ balances }) => balances,
            }),
        );
        expect(error.kind).toBe("diverged");
        expect(error.message).toContain("crash before commit");
        expect(error.message).toContain(
            'reproduce: assertConverges({ ...options, mode: "exhaustive"',
        );
        expect(error.message).toContain('-     "a": 36');
        expect(error.message).toMatch(/Baseline snapshot:[\s\S]*Diverging snapshot:/);
    });

    it("an arrival-order consumer diverges; the printed seed reproduces the same failure", async () => {
        const options = {
            engineFactory: ({ createEngine }: ChaosContext) => {
                const names = new Map<string, string>();
                const engine = createEngine().handle(
                    defineEvent({ type: "renamed", mode: "idempotent", schema: schema<Named>() }),
                    (p, ctx) => ctx.tx.onCommit(() => names.set(p.id, p.name)), // BUG: last arrival wins
                );
                return { engine, names };
            },
            events: ["v1", "v2", "v3"].map((name, i) => ({
                messageId: `r${i}`,
                type: "renamed",
                payload: { id: "u", name, version: i + 1 },
            })),
            mode: "seeded" as const,
            seed: 42,
            runs: 50,
            snapshot: ({ names }: { names: Map<string, string> }) => names,
        };
        const error = await failure(assertConverges(options));
        expect(error.message).toMatch(/seed: \d+ \(0x[0-9a-f]+\)/);
        expect(error.trace.length).toBeGreaterThan(0);
        const again = await failure(assertConverges({ ...options, ...error.reproduce }));
        expect(again.trace).toEqual(error.trace);
        expect(again.actual).toEqual(error.actual);
    });

    it("state mode with producer versions converges where arrival order did not", async () => {
        await assertConverges({
            engineFactory: ({ createEngine }) => {
                const names = new Map<string, string>();
                const engine = createEngine().handle(renamed, (p, ctx) =>
                    ctx.tx.onCommit(() => names.set(p.id, p.name)),
                );
                return { engine, names };
            },
            events: ["v1", "v2", "v3"].map((name, i) => ({
                messageId: `r${i}`,
                type: "renamed",
                payload: { id: "u", name, version: i + 1 },
            })),
            mode: "seeded",
            seed: 42,
            runs: 50,
            snapshot: ({ names }) => names,
        });
    });

    it("reports PARKED deferrals that nothing fulfills (stuck), unless allowParked", async () => {
        type Child = { id: string; parent: string };
        const child = defineEvent({ type: "child", mode: "idempotent", schema: schema<Child>() });
        const options = {
            engineFactory: ({ createEngine }: ChaosContext) => {
                const rows = new Set<string>();
                const engine = createEngine().handle(child, (p, ctx) => {
                    if (!rows.has(p.parent)) ctx.deferUntil(`row:${p.parent}`, "parent missing");
                    ctx.tx.onCommit(() => rows.add(p.id));
                    ctx.fulfill(`row:${p.id}`);
                });
                return { engine, rows };
            },
            events: [
                { messageId: "b", type: "child", payload: { id: "b", parent: "a" } },
                { messageId: "c", type: "child", payload: { id: "c", parent: "b" } },
            ],
            snapshot: ({ rows }: { rows: Set<string> }) => rows,
        };
        const error = await failure(assertConverges(options));
        expect(error.kind).toBe("stuck");
        expect(error.message).toContain("b waiting for row:a");
        const report = await assertConverges({ ...options, allowParked: true });
        expect(report.baseline.parked).toEqual(["b waiting for row:a", "c waiting for row:b"]);
    });

    it("guards against livelock with maxSteps", async () => {
        const error = await failure(
            assertConverges({
                engineFactory: ({ createEngine }) =>
                    createEngine({ retry: { maxAttempts: 1_000 } }).handle(credit, () => {
                        throw new Error("always failing");
                    }),
                events: credits.slice(0, 2),
                maxSteps: 20,
                maxRedeliveries: 100,
                snapshot: () => null,
            }),
        );
        expect(error.kind).toBe("step_limit");
    });

    it("enforces the factorial safety cap and validates options", () => {
        const many = Array.from(
            { length: 8 },
            (_, i) => ({ ...credits[0], messageId: `m${i}` }) as EventEnvelope,
        );
        const base = {
            engineFactory: () => ({
                process: async () => ({ status: "applied", messageId: "", type: "" }) as const,
                drainOnce: async () => ({ claimed: 0, more: false }),
            }),
            snapshot: () => 1,
        };
        expect(() => createChaosHarness({ ...base, events: many, mode: "exhaustive" })).toThrow(
            /40320 permutations \(> maxPermutations 5040\)/,
        );
        expect(() =>
            createChaosHarness({
                ...base,
                events: many,
                mode: "exhaustive",
                maxPermutations: 40_320,
            }),
        ).not.toThrow();
        expect(() => createChaosHarness({ ...base, events: [] })).toThrow(
            /events must not be empty/,
        );
        expect(() => createChaosHarness({ ...base, events: many, faults: { crashes: 2 } })).toThrow(
            /within \[0, 1\]/,
        );
    });

    it("seeded runs are deterministic for a given seed", async () => {
        const run = () =>
            assertConverges({
                engineFactory: ({ createEngine }) => {
                    const total = { n: 0 };
                    const engine = createEngine().handle(credit, (p, ctx) =>
                        ctx.tx.onCommit(() => void (total.n += p.amount)),
                    );
                    return { engine, total };
                },
                events: credits,
                mode: "seeded",
                seed: 7,
                runs: 30,
                snapshot: ({ total }) => total.n,
            });
        const [a, b] = [await run(), await run()];
        expect(a).toEqual(b);
    });

    it("canonicalize normalizes Maps, Sets, Dates and key order", () => {
        expect(
            canonicalize({ b: new Set([2, 1]), a: new Map([["y", new Date(0)]]), u: undefined }),
        ).toEqual({
            a: { y: "1970-01-01T00:00:00.000Z" },
            b: [1, 2],
        });
        expect(JSON.stringify(canonicalize({ b: 1, a: 2 }))).toBe(
            JSON.stringify(canonicalize({ a: 2, b: 1 })),
        );
    });
});
