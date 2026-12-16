import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HybridTriggerLoop, NonRetryableError, type LoopRunResult } from "../src/index.js";

interface Deferred {
    readonly promise: Promise<LoopRunResult | void>;
    resolve(value?: LoopRunResult): void;
    reject(error: unknown): void;
}

function deferred(): Deferred {
    let resolve!: (value: LoopRunResult | void) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<LoopRunResult | void>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve: (value) => resolve(value), reject };
}

beforeEach(() => {
    vi.useFakeTimers();
});
afterEach(() => {
    vi.useRealTimers();
});

describe("HybridTriggerLoop", () => {
    it("start() performs an initial run, then level sweeps fire at the interval", async () => {
        const run = vi.fn(async () => undefined);
        const loop = new HybridTriggerLoop({
            name: "t",
            run,
            levelIntervalMs: 1000,
            jitterRatio: 0,
            random: () => 0.5,
        });
        loop.start();
        await vi.advanceTimersByTimeAsync(0);
        expect(run).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(999);
        expect(run).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(1);
        expect(run).toHaveBeenCalledTimes(2);
        await vi.advanceTimersByTimeAsync(3000);
        expect(run).toHaveBeenCalledTimes(5);
        await loop.stop();
    });

    it("jitter stays within [interval*(1-j), interval*(1+j)] using injected random", async () => {
        for (const [random, expected] of [
            [0, 800],
            [0.5, 1000],
            [0.999999, 1200],
        ] as const) {
            const run = vi.fn(async () => undefined);
            const loop = new HybridTriggerLoop({
                name: "t",
                run,
                levelIntervalMs: 1000,
                jitterRatio: 0.2,
                random: () => random,
            });
            loop.start();
            await vi.advanceTimersByTimeAsync(0);
            expect(run).toHaveBeenCalledTimes(1);
            await vi.advanceTimersByTimeAsync(expected - 2);
            expect(run).toHaveBeenCalledTimes(1);
            await vi.advanceTimersByTimeAsync(3);
            expect(run).toHaveBeenCalledTimes(2);
            await loop.stop();
        }
    });

    it("coalesces N triggers during a run into exactly one trailing run", async () => {
        const gates: Deferred[] = [];
        const run = vi.fn(() => {
            const gate = deferred();
            gates.push(gate);
            return gate.promise;
        });
        const loop = new HybridTriggerLoop({
            name: "t",
            run,
            levelIntervalMs: 60_000,
            jitterRatio: 0,
        });
        loop.start();
        expect(run).toHaveBeenCalledTimes(1);
        expect(loop.isRunning).toBe(true);
        expect(loop.state).toBe("running");
        for (let i = 0; i < 25; i++) loop.trigger();
        expect(run).toHaveBeenCalledTimes(1);
        gates[0]?.resolve();
        await vi.advanceTimersByTimeAsync(0);
        expect(run).toHaveBeenCalledTimes(2);
        gates[1]?.resolve();
        await vi.advanceTimersByTimeAsync(0);
        expect(run).toHaveBeenCalledTimes(2);
        expect(loop.state).toBe("idle");
        await loop.stop();
    });

    it("trigger() when idle runs promptly without waiting for the level timer", async () => {
        const run = vi.fn(async () => undefined);
        const loop = new HybridTriggerLoop({
            name: "t",
            run,
            levelIntervalMs: 60_000,
            jitterRatio: 0,
        });
        loop.start();
        await vi.advanceTimersByTimeAsync(0);
        loop.trigger();
        await vi.advanceTimersByTimeAsync(0);
        expect(run).toHaveBeenCalledTimes(2);
        await loop.stop();
    });

    it("never overlaps runs", async () => {
        let active = 0;
        let peak = 0;
        const loop = new HybridTriggerLoop({
            name: "t",
            levelIntervalMs: 10,
            jitterRatio: 0,
            run: async () => {
                active++;
                peak = Math.max(peak, active);
                await new Promise((r) => setTimeout(r, 50));
                active--;
            },
        });
        loop.start();
        for (let i = 0; i < 10; i++) {
            loop.trigger();
            await vi.advanceTimersByTimeAsync(20);
        }
        const stopping = loop.stop();
        await vi.advanceTimersByTimeAsync(100);
        await stopping;
        expect(peak).toBe(1);
    });

    it("drains batches immediately while run returns more:true", async () => {
        const results: LoopRunResult[] = [{ more: true }, { more: true }, { more: false }];
        const run = vi.fn(async () => results.shift());
        const loop = new HybridTriggerLoop({
            name: "t",
            run,
            levelIntervalMs: 60_000,
            jitterRatio: 0,
        });
        loop.start();
        await vi.advanceTimersByTimeAsync(0);
        expect(run).toHaveBeenCalledTimes(3);
        await loop.stop();
    });

    it("backs off exponentially, caps at maxMs, and resets after success", async () => {
        let fail = true;
        const onError = vi.fn();
        const run = vi.fn(async () => {
            if (fail) throw new Error("down");
        });
        const loop = new HybridTriggerLoop({
            name: "t",
            run,
            levelIntervalMs: 1_000_000,
            jitterRatio: 0,
            backoff: { initialMs: 100, maxMs: 350, factor: 2 },
            onError,
        });
        loop.start();
        await vi.advanceTimersByTimeAsync(0);
        expect(run).toHaveBeenCalledTimes(1);
        expect(loop.state).toBe("backoff");
        await vi.advanceTimersByTimeAsync(99);
        expect(run).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(1); // 100
        expect(run).toHaveBeenCalledTimes(2);
        await vi.advanceTimersByTimeAsync(200); // 200
        expect(run).toHaveBeenCalledTimes(3);
        await vi.advanceTimersByTimeAsync(349); // capped 350
        expect(run).toHaveBeenCalledTimes(3);
        await vi.advanceTimersByTimeAsync(1);
        expect(run).toHaveBeenCalledTimes(4);
        expect(onError.mock.calls.map(([, info]) => info.nextDelayMs)).toEqual([
            100, 200, 350, 350,
        ]);

        fail = false;
        await vi.advanceTimersByTimeAsync(350);
        expect(run).toHaveBeenCalledTimes(5); // success
        fail = true;
        loop.trigger();
        await vi.advanceTimersByTimeAsync(0);
        expect(onError.mock.calls.at(-1)?.[1].nextDelayMs).toBe(100); // reset
        await loop.stop();
    });

    it("keeps the loop alive on NonRetryableError and reports it as non-retryable", async () => {
        const onError = vi.fn();
        const error = vi.fn();
        const run = vi.fn(async () => {
            throw new NonRetryableError("poison");
        });
        const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error };
        const loop = new HybridTriggerLoop({
            name: "t",
            run,
            levelIntervalMs: 1000,
            backoff: { initialMs: 10, maxMs: 10, factor: 2 },
            logger,
            onError: (e, info) => {
                onError(e, info);
                throw new Error("hook failure is swallowed");
            },
        });
        loop.start();
        await vi.advanceTimersByTimeAsync(25);
        expect(run.mock.calls.length).toBeGreaterThanOrEqual(2);
        expect(onError.mock.calls[0]?.[1].retryable).toBe(false);
        expect(error).toHaveBeenCalled();
        await loop.stop();
    });

    it("stop() aborts the signal, awaits the in-flight run, and prevents further runs", async () => {
        const gate = deferred();
        let signal: AbortSignal | undefined;
        const run = vi.fn((s: AbortSignal) => {
            signal = s;
            return gate.promise;
        });
        const loop = new HybridTriggerLoop({
            name: "t",
            run,
            levelIntervalMs: 100,
            jitterRatio: 0,
        });
        loop.start();
        let stopped = false;
        const stopping = loop.stop().then(() => {
            stopped = true;
        });
        expect(signal?.aborted).toBe(true);
        expect(loop.state).toBe("stopping");
        await vi.advanceTimersByTimeAsync(10);
        expect(stopped).toBe(false);
        loop.trigger(); // ignored while stopping
        gate.resolve();
        await stopping;
        expect(stopped).toBe(true);
        expect(loop.state).toBe("stopped");
        await vi.advanceTimersByTimeAsync(10_000);
        loop.trigger();
        expect(run).toHaveBeenCalledTimes(1);
    });

    it("stop() is idempotent and safe before start", async () => {
        const run = vi.fn(async () => undefined);
        const loop = new HybridTriggerLoop({ name: "t", run, levelIntervalMs: 100 });
        await loop.stop();
        loop.start();
        await vi.advanceTimersByTimeAsync(0);
        const a = loop.stop();
        const b = loop.stop();
        expect(a).toBe(b);
        await Promise.all([a, b]);
        await loop.stop();
        expect(loop.state).toBe("stopped");
    });

    it("stop({drainTimeoutMs}) gives up on a hung run", async () => {
        const run = vi.fn(() => new Promise<void>(() => undefined));
        const loop = new HybridTriggerLoop({ name: "t", run, levelIntervalMs: 100 });
        loop.start();
        const stopping = loop.stop({ drainTimeoutMs: 500 });
        await vi.advanceTimersByTimeAsync(500);
        await stopping;
        expect(loop.state).toBe("stopped");
    });
});
