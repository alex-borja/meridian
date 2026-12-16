import { MeridianError } from "@meridian/core";
import {
    createEventEngine,
    createInMemoryStorage,
    type DispatchResult,
    type DrainResult,
    type EventEngine,
    type EventEngineOptions,
    type EventEnvelope,
    type EventStorage,
    type InMemoryTx,
} from "@meridian/events";
import { canonicalize, lineDiff, pretty } from "./canonical.js";
import { ChaosProbe } from "./chaos-storage.js";
import {
    createRandom,
    defaultSeed,
    factorial,
    nextSeed,
    permutationAt,
    permutationSeed,
    shuffledOrder,
} from "./prng.js";

/** The part of an `EventEngine` the harness drives. */
export interface ChaosEngine {
    process(
        envelope: EventEnvelope,
        options?: { readonly attempt?: number },
    ): Promise<DispatchResult>;
    drainOnce(): Promise<DrainResult>;
}

/** What `engineFactory` returns: an engine, or any object exposing one as `engine`. */
export type ChaosTarget = ChaosEngine | { readonly engine: ChaosEngine };

/** Handed to `engineFactory` once per run. */
export interface ChaosContext {
    /** Seed of this run. */
    readonly seed: number;
    /** Virtual clock (epoch ms) the harness advances; pass it to storages and engines. */
    now(): number;
    /**
     * In-memory engine wired for chaos: `createInMemoryStorage({ now })` (or `options.storage`)
     * wrapped with `wrapStorage`, the virtual clock, consumerId "chaos". Register handlers on it.
     */
    createEngine(
        options?: Partial<Omit<EventEngineOptions<InMemoryTx>, "now">>,
    ): EventEngine<InMemoryTx>;
    /** Enables crash-before-commit injection and stuck-deferral detection on a custom storage. */
    wrapStorage<S extends EventStorage<unknown>>(storage: S): S;
}

export interface ChaosFaults {
    /** Probability that a delivery is redelivered later (broker duplicate / lost ack). Default 0.3. */
    readonly duplicates?: number;
    /** Probability that a delivery or drain crashes after the handler, before commit. Default 0.2. */
    readonly crashes?: number;
    /** Probability of a deferral drain pass between two deliveries. Default 0.3. */
    readonly drains?: number;
    /** Max deliveries processed concurrently (exercises entity locks). Default 1. */
    readonly concurrency?: number;
}

export interface ChaosOptions<T extends ChaosTarget> {
    /** Fresh, isolated engine (+ state) per run. */
    engineFactory(chaos: ChaosContext): T | Promise<T>;
    /** Deliveries of one scenario; their given order is the baseline. */
    readonly events: readonly EventEnvelope[];
    /** Domain state to compare once the run is quiescent (Maps/Sets/Dates are normalized). */
    snapshot(target: NoInfer<T>): unknown;
    /** Default: "exhaustive" when `events.length! <= maxPermutations`, else "seeded". */
    readonly mode?: "exhaustive" | "seeded";
    /** Default: fixed `0x5eed` in exhaustive mode; `MERIDIAN_CHAOS_SEED` or random in seeded mode. */
    readonly seed?: number;
    /** Seeded mode: number of runs. Default 200. */
    readonly runs?: number;
    /** Exhaustive mode safety cap on `events.length!`. Default 5040 (7 events). */
    readonly maxPermutations?: number;
    /** Exhaustive mode: run only this permutation index (reproduction). */
    readonly permutation?: number;
    /** `false` disables every fault (pure reordering). */
    readonly faults?: ChaosFaults | false;
    /** Per-run guard on deliveries + drain passes; exceeding it fails as a livelock. Default 10_000. */
    readonly maxSteps?: number;
    /** Redeliveries after a `retryable_error`, like a broker. Default 3. */
    readonly maxRedeliveries?: number;
    /** Accept runs that end with PARKED deferrals (they are still compared). Default false. */
    readonly allowParked?: boolean;
}

export interface ChaosOutcome {
    readonly state: unknown;
    readonly deadLettered: readonly string[];
    readonly parked: readonly string[];
}

export interface ChaosReport {
    readonly mode: "exhaustive" | "seeded";
    readonly seed: number;
    readonly runs: number;
    readonly steps: number;
    readonly faults: {
        readonly duplicates: number;
        readonly crashes: number;
        readonly drains: number;
        readonly parallel: number;
    };
    readonly baseline: ChaosOutcome;
}

/** Options that replay exactly one failing run: `{ ...options, ...error.reproduce }`. */
export interface ChaosReproduction {
    readonly mode: "exhaustive" | "seeded";
    readonly seed: number;
    readonly runs?: number;
    readonly permutation?: number;
    readonly faults?: false;
}

export type ConvergenceFailureKind = "diverged" | "stuck" | "step_limit";

/** Readable convergence failure: seed, reproduction options, delivery trace, snapshots + diff. */
export class ConvergenceError extends MeridianError {
    readonly kind: ConvergenceFailureKind;
    readonly seed: number;
    readonly reproduce: ChaosReproduction;
    readonly trace: readonly string[];
    readonly baseline: ChaosOutcome | undefined;
    readonly actual: ChaosOutcome | undefined;

    constructor(input: {
        kind: ConvergenceFailureKind;
        label: string;
        seed: number;
        reproduce: ChaosReproduction;
        trace: readonly string[];
        baseline?: ChaosOutcome;
        actual?: ChaosOutcome;
        detail: string;
    }) {
        const sections = [
            `meridian chaos: ${input.label} ${HEADLINES[input.kind]}`,
            `  seed: ${input.seed} (0x${input.seed.toString(16)})`,
            `  reproduce: assertConverges({ ...options, ${Object.entries(input.reproduce)
                .map(([k, v]) => `${k}: ${JSON.stringify(v)}`)
                .join(", ")} })`,
            "",
            input.detail,
            "",
            `Delivery sequence (${input.trace.length} steps):`,
            ...input.trace.map((line, i) => `  ${String(i + 1).padStart(3)}. ${line}`),
        ];
        if (input.baseline && input.actual) {
            const expected = pretty(input.baseline);
            const actual = pretty(input.actual);
            sections.push(
                "",
                "Diff (- baseline, + this run):",
                lineDiff(expected, actual),
                "",
                `Baseline snapshot:\n${clip(expected)}`,
                "",
                `Diverging snapshot:\n${clip(actual)}`,
            );
        }
        super(sections.join("\n"), { code: `CHAOS_${input.kind.toUpperCase()}` });
        this.name = "ConvergenceError";
        this.kind = input.kind;
        this.seed = input.seed;
        this.reproduce = input.reproduce;
        this.trace = input.trace;
        this.baseline = input.baseline;
        this.actual = input.actual;
    }
}

const HEADLINES: Record<ConvergenceFailureKind, string> = {
    diverged: "did not converge to the baseline state",
    stuck: "ended with PARKED deferrals (unfulfilled causal wait or causal loop)",
    step_limit: "exceeded maxSteps (livelock / redelivery loop)",
};

function clip(text: string, max = 4_000): string {
    return text.length <= max
        ? text
        : `${text.slice(0, max)}\n... (${text.length - max} more chars)`;
}

type PlanStep =
    | {
          readonly kind: "deliver";
          readonly event: number;
          readonly duplicate: boolean;
          readonly crash: boolean;
          /** Runs concurrently with the previous delivery. */
          readonly parallel: boolean;
      }
    | { readonly kind: "drain"; readonly crash: boolean };

interface ResolvedFaults {
    readonly duplicates: number;
    readonly crashes: number;
    readonly drains: number;
    readonly concurrency: number;
}

const NO_FAULTS: ResolvedFaults = { duplicates: 0, crashes: 0, drains: 0, concurrency: 1 };
const START_MS = 1_700_000_000_000;

class StepLimitSignal extends Error {}

export interface ChaosHarness {
    /** Runs the baseline then every permutation / seeded run; throws `ConvergenceError` on the first failure. */
    assertConverges(): Promise<ChaosReport>;
    /** Executes one run for an explicit delivery order (indices into `events`) and seed. */
    runOnce(order: readonly number[], seed: number): Promise<ChaosOutcome>;
}

export function createChaosHarness<T extends ChaosTarget>(options: ChaosOptions<T>): ChaosHarness {
    const events = options.events;
    if (events.length === 0) throw configError("events must not be empty");
    const maxPermutations = positive("maxPermutations", options.maxPermutations ?? 5040);
    const total = factorial(events.length);
    const mode = options.mode ?? (total <= maxPermutations ? "exhaustive" : "seeded");
    if (mode === "exhaustive" && total > maxPermutations) {
        throw configError(
            `exhaustive mode over ${events.length} events needs ${total} permutations (> maxPermutations ${maxPermutations}); raise maxPermutations or use mode: "seeded"`,
        );
    }
    const seed = (options.seed ?? (mode === "exhaustive" ? 0x5eed : defaultSeed())) >>> 0;
    const runs = positive("runs", options.runs ?? 200);
    const maxSteps = positive("maxSteps", options.maxSteps ?? 10_000);
    const maxRedeliveries = Math.max(0, options.maxRedeliveries ?? 3);
    const faults: ResolvedFaults =
        options.faults === false
            ? NO_FAULTS
            : {
                  duplicates: probability("duplicates", options.faults?.duplicates ?? 0.3),
                  crashes: probability("crashes", options.faults?.crashes ?? 0.2),
                  drains: probability("drains", options.faults?.drains ?? 0.3),
                  concurrency: positive("concurrency", options.faults?.concurrency ?? 1),
              };
    const counters = { steps: 0, duplicates: 0, crashes: 0, drains: 0, parallel: 0 };

    const plan = (order: readonly number[], random: () => number, f: ResolvedFaults) => {
        const items = order.map((event) => ({ event, duplicate: false }));
        for (const event of order) {
            if (random() >= f.duplicates) continue;
            const at = items.findIndex((item) => item.event === event && !item.duplicate);
            const pos = at + 1 + Math.floor(random() * (items.length - at));
            items.splice(pos, 0, { event, duplicate: true });
        }
        const steps: PlanStep[] = [];
        let group = 0;
        for (const item of items) {
            const previous = steps[steps.length - 1];
            const parallel =
                f.concurrency > 1 &&
                previous?.kind === "deliver" &&
                group < f.concurrency &&
                random() < 0.5;
            group = parallel ? group + 1 : 1;
            const crash = !parallel && random() < f.crashes;
            steps.push({
                kind: "deliver",
                event: item.event,
                duplicate: item.duplicate,
                crash,
                parallel,
            });
            if (random() < f.drains) steps.push({ kind: "drain", crash: random() < f.crashes });
        }
        return steps;
    };

    const execute = async (steps: readonly PlanStep[], runSeed: number, trace: string[]) => {
        let clock = START_MS;
        const probe = new ChaosProbe();
        const context: ChaosContext = {
            seed: runSeed,
            now: () => clock,
            wrapStorage: (storage) => probe.wrap(storage),
            createEngine: (engineOptions = {}) =>
                createEventEngine<InMemoryTx>({
                    consumerId: "chaos",
                    deferral: { levelIntervalMs: 3_600_000 },
                    ...engineOptions,
                    storage: probe.wrap(
                        engineOptions.storage ?? createInMemoryStorage({ now: () => clock }),
                    ),
                    now: () => clock,
                }),
        };
        const target = await options.engineFactory(context);
        const engine: ChaosEngine = "engine" in target ? target.engine : target;
        let used = 0;
        const guard = () => {
            counters.steps += 1;
            if (++used > maxSteps) throw new StepLimitSignal();
        };
        const deliver = async (step: Extract<PlanStep, { kind: "deliver" }>) => {
            const envelope = events[step.event] as EventEnvelope;
            const label = `${envelope.messageId} (${envelope.type})`;
            let attempt = 1;
            const crash = step.crash && probe.wrapped;
            if (crash) probe.armCrash();
            guard();
            let result = await engine.process(envelope, { attempt });
            const fired = crash && probe.disarm();
            const tags = [
                step.duplicate && "duplicate",
                step.parallel && "parallel",
                fired && "crash before commit",
                step.crash && !crash && "lost ack",
            ].filter(Boolean);
            trace.push(
                `deliver   ${label}${tags.length ? ` [${tags.join(", ")}]` : ""} -> ${describe(result)}`,
            );
            if (step.crash && !crash) {
                guard();
                result = await engine.process(envelope, { attempt: ++attempt });
                trace.push(
                    `redeliver ${label} (attempt ${attempt}, ack was lost) -> ${describe(result)}`,
                );
            }
            for (let r = 0; r < maxRedeliveries && result.status === "retryable_error"; r++) {
                guard();
                result = await engine.process(envelope, { attempt: ++attempt });
                trace.push(`redeliver ${label} (attempt ${attempt}) -> ${describe(result)}`);
            }
        };
        const drain = async (crash: boolean, tag: string, always: boolean) => {
            const armed = crash && probe.wrapped;
            if (armed) probe.armCrash();
            guard();
            let outcome: string;
            let claimed = 0;
            try {
                const result = await engine.drainOnce();
                claimed = result.claimed;
                outcome = `claimed ${result.claimed}${result.more ? " (more)" : ""}`;
            } catch (error) {
                outcome = `threw ${String(error)}`;
            }
            const fired = armed && probe.disarm();
            if (always || claimed > 0 || fired)
                trace.push(`${tag} ${fired ? "[crash before commit] " : ""}-> ${outcome}`);
            return claimed;
        };

        for (let i = 0; i < steps.length; i++) {
            const step = steps[i] as PlanStep;
            if (step.kind === "drain") {
                await drain(step.crash, "drain    ", true);
            } else {
                const group = [step];
                while (
                    steps[i + 1]?.kind === "deliver" &&
                    (steps[i + 1] as { parallel: boolean }).parallel
                )
                    group.push(steps[++i] as Extract<PlanStep, { kind: "deliver" }>);
                await Promise.all(group.map(deliver));
            }
            clock += 1;
        }
        // Drain to quiescence: jump the virtual clock to the next due deferral until nothing is left.
        let idle = 0;
        for (;;) {
            if ((await drain(false, "settle   ", false)) > 0) {
                idle = 0;
                clock += 1;
                continue;
            }
            if (probe.wrapped) {
                const { nextDueAt } = await probe.openDeferrals();
                if (nextDueAt === undefined) break;
                clock = Math.max(clock + 1, nextDueAt);
                continue;
            }
            if (++idle >= 2) break;
            clock += 3_600_000;
        }
        const { parked } = probe.wrapped ? await probe.openDeferrals() : { parked: [] };
        return Object.freeze({
            state: canonicalize(await options.snapshot(target)),
            deadLettered: probe.deadLettered,
            parked: parked.map(([messageId, key]) => `${messageId} waiting for ${key}`),
        });
    };

    const attempt = async (
        label: string,
        pickOrder: (random: () => number) => readonly number[],
        runSeed: number,
        f: ResolvedFaults,
        reproduce: ChaosReproduction,
        baseline: ChaosOutcome | undefined,
    ): Promise<ChaosOutcome> => {
        const random = createRandom(runSeed);
        const order = pickOrder(random);
        const steps = plan(order, random, f);
        for (const step of steps) {
            if (step.kind === "drain") counters.drains += 1;
            else {
                if (step.duplicate) counters.duplicates += 1;
                if (step.crash) counters.crashes += 1;
                if (step.parallel) counters.parallel += 1;
            }
        }
        const trace: string[] = [];
        const fail = (kind: ConvergenceFailureKind, detail: string, actual?: ChaosOutcome) =>
            new ConvergenceError({
                kind,
                label,
                seed: runSeed,
                reproduce,
                trace,
                ...(baseline && actual ? { baseline, actual } : {}),
                detail,
            });
        let outcome: ChaosOutcome;
        try {
            outcome = await execute(steps, runSeed, trace);
        } catch (error) {
            if (error instanceof StepLimitSignal)
                throw fail(
                    "step_limit",
                    `More than ${maxSteps} deliveries/drain passes in one run.`,
                );
            throw error;
        }
        if (outcome.parked.length > 0 && !options.allowParked) {
            throw fail(
                "stuck",
                `Still PARKED after draining to quiescence:\n${outcome.parked.map((p) => `  - ${p}`).join("\n")}\nNothing will ever fulfill these keys (missing producer event, or a causal cycle). Set allowParked: true if this is intended.`,
            );
        }
        if (baseline && JSON.stringify(outcome) !== JSON.stringify(baseline)) {
            throw fail(
                "diverged",
                `Delivery order: ${order.map((i) => events[i]?.messageId).join(", ")}`,
                outcome,
            );
        }
        return outcome;
    };

    const identity = events.map((_, i) => i);
    return {
        runOnce: (order, runSeed) => {
            const trace: string[] = [];
            return execute(plan(order, createRandom(runSeed >>> 0), faults), runSeed >>> 0, trace);
        },
        async assertConverges() {
            const baseline = await attempt(
                "baseline (given order, no faults)",
                () => identity,
                seed,
                NO_FAULTS,
                { mode, seed, faults: false },
                undefined,
            );
            let executed = 0;
            if (mode === "exhaustive") {
                const indices =
                    options.permutation === undefined
                        ? Array.from({ length: total }, (_, i) => i)
                        : [options.permutation];
                for (const index of indices) {
                    if (!Number.isSafeInteger(index) || index < 0 || index >= total)
                        throw configError(`permutation must be an integer in [0, ${total})`);
                    await attempt(
                        `permutation ${index + 1}/${total}`,
                        () => permutationAt(events.length, index),
                        permutationSeed(seed, index),
                        faults,
                        { mode, seed, permutation: index },
                        baseline,
                    );
                    executed += 1;
                }
            } else {
                let runSeed = seed;
                for (let run = 0; run < runs; run++) {
                    await attempt(
                        `seeded run ${run + 1}/${runs}`,
                        (random) => shuffledOrder(events.length, random),
                        runSeed,
                        faults,
                        { mode, seed: runSeed, runs: 1 },
                        baseline,
                    );
                    executed += 1;
                    runSeed = nextSeed(runSeed);
                }
            }
            return Object.freeze({
                mode,
                seed,
                runs: executed,
                steps: counters.steps,
                faults: {
                    duplicates: counters.duplicates,
                    crashes: counters.crashes,
                    drains: counters.drains,
                    parallel: counters.parallel,
                },
                baseline,
            });
        },
    };
}

/**
 * Asserts that `events` converge to the same snapshot under every delivery order (exhaustive)
 * or `runs` seeded shuffles, with duplicate deliveries, crash-before-commit redeliveries and
 * interleaved deferral drains. Throws a `ConvergenceError` with seed, trace and diff.
 */
export function assertConverges<T extends ChaosTarget>(
    options: ChaosOptions<T>,
): Promise<ChaosReport> {
    return createChaosHarness(options).assertConverges();
}

function describe(result: DispatchResult): string {
    const extra = result.waitingFor ?? result.reason;
    return extra && result.status !== "applied" ? `${result.status} (${extra})` : result.status;
}

function configError(message: string): MeridianError {
    return new MeridianError(`meridian chaos: ${message}`, { code: "CHAOS_INVALID_OPTIONS" });
}

function positive(name: string, value: number): number {
    if (!Number.isSafeInteger(value) || value < 1)
        throw configError(`${name} must be a positive integer`);
    return value;
}

function probability(name: string, value: number): number {
    if (!(value >= 0 && value <= 1)) throw configError(`faults.${name} must be within [0, 1]`);
    return value;
}
