import { MeridianError } from "@meridian/core";
import type { EventStorage, OutboxStore } from "@meridian/events/ports";
import { CONFORMANCE_CASES } from "./cases.js";

export interface ConformanceClock {
    now(): number;
    advance(ms: number): void;
}

/** Fresh per case. Every case uses its own `consumerId` / `stream`, so subjects may share a database. */
export interface ConformanceContext {
    /** Pass to the storage (`createXStorage({ now: clock.now })`); cases advance it explicitly. */
    readonly clock: ConformanceClock;
    readonly consumerId: string;
    readonly stream: string;
}

export interface ConformanceSubject<TTx> {
    readonly storage: EventStorage<TTx>;
    /** When given, the outbox cases run against it. */
    readonly outbox?: OutboxStore<TTx>;
    dispose?(): void | Promise<void>;
}

export type ConformanceFactory<TTx> = (
    context: ConformanceContext,
) => ConformanceSubject<TTx> | Promise<ConformanceSubject<TTx>>;

export interface ConformanceCase {
    readonly group: string;
    readonly name: string;
    /** `true` when the case needs `subject.outbox`. */
    readonly outbox: boolean;
    run<TTx>(subject: ConformanceSubject<TTx>, context: ConformanceContext): Promise<void>;
}

/** Minimal test-runner surface (vitest, jest, node:test, mocha all fit). */
export interface ConformanceRunner {
    describe(name: string, fn: () => void): void;
    it(name: string, fn: () => Promise<void>, timeout?: number): void;
}

export interface ConformanceCaseOptions {
    /** Run the outbox cases (requires `subject.outbox`). Default true. */
    readonly outbox?: boolean;
}

export interface ConformanceOptions extends Partial<ConformanceRunner>, ConformanceCaseOptions {
    /** Suite title. Default "storage conformance". */
    readonly name?: string;
    /** Per-case timeout (ms). Default 20_000. */
    readonly timeoutMs?: number;
}

let sequence = 0;

/** Every TCK case bound to `factory`, for custom runners. */
export function storageConformanceCases<TTx>(
    factory: ConformanceFactory<TTx>,
    options: ConformanceCaseOptions = {},
): { readonly group: string; readonly name: string; run(): Promise<void> }[] {
    const withOutbox = options.outbox ?? true;
    return CONFORMANCE_CASES.filter((c) => withOutbox || !c.outbox).map((testCase) => ({
        group: testCase.group,
        name: testCase.name,
        async run() {
            let t = 1_750_000_000_000;
            const id = `tck${Date.now().toString(36)}${(++sequence).toString(36)}${Math.random().toString(36).slice(2, 6)}`;
            const context: ConformanceContext = {
                clock: { now: () => t, advance: (ms) => void (t += ms) },
                consumerId: id,
                stream: `${id}-stream`,
            };
            const subject = await factory(context);
            try {
                if (testCase.outbox && !subject.outbox) {
                    throw new MeridianError(
                        "storage conformance: subject.outbox is missing; return it from the factory or pass { outbox: false }",
                        { code: "TCK_NO_OUTBOX" },
                    );
                }
                await testCase.run(subject, context);
            } finally {
                await subject.dispose?.();
            }
        },
    }));
}

/**
 * Storage TCK: registers one test per port behaviour (inbox, watermarks, tombstones, locks,
 * deferrals, dead letters, outbox) so any `EventStorage` can prove it is substitutable for
 * `InMemoryStorage` / `PostgresStorage` (LSP). Pass your runner's `describe` / `it`, or rely
 * on runner globals.
 */
export function runStorageConformanceSuite<TTx>(
    factory: ConformanceFactory<TTx>,
    options: ConformanceOptions = {},
): void {
    const runner = resolveRunner(options);
    const timeout = options.timeoutMs ?? 20_000;
    const cases = storageConformanceCases(factory, options);
    runner.describe(options.name ?? "storage conformance", () => {
        for (const group of [...new Set(cases.map((c) => c.group))]) {
            runner.describe(group, () => {
                for (const testCase of cases.filter((c) => c.group === group))
                    runner.it(testCase.name, () => testCase.run(), timeout);
            });
        }
    });
}

function resolveRunner(options: Partial<ConformanceRunner>): ConformanceRunner {
    const globals = globalThis as Partial<ConformanceRunner>;
    const describe = options.describe ?? globals.describe;
    const it = options.it ?? globals.it;
    if (!describe || !it) {
        throw new MeridianError(
            "runStorageConformanceSuite: pass { describe, it } from your test runner (no globals found)",
            { code: "TCK_NO_RUNNER" },
        );
    }
    return { describe, it };
}
