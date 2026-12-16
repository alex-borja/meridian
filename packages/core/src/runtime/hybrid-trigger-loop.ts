import { NonRetryableError } from "../errors.js";
import { noopLogger, type Logger } from "../logging.js";
import { noopTelemetry, type TelemetrySink } from "../telemetry.js";

export interface LoopRunResult {
    /** `true` re-runs immediately (batch draining). */
    readonly more?: boolean;
}

export interface BackoffOptions {
    readonly initialMs: number;
    readonly maxMs: number;
    readonly factor: number;
}

export interface LoopErrorInfo {
    readonly loop: string;
    readonly consecutiveFailures: number;
    readonly nextDelayMs: number;
    readonly retryable: boolean;
}

export interface HybridTriggerLoopOptions {
    readonly name: string;
    readonly run: (signal: AbortSignal) => Promise<LoopRunResult | void>;
    /** Level-triggered reconciliation period (before jitter). */
    readonly levelIntervalMs: number;
    /** Fraction of `levelIntervalMs` used as +/- jitter. Default 0.2. */
    readonly jitterRatio?: number;
    /** Default `{ initialMs: 1000, maxMs: 30000, factor: 2 }`. */
    readonly backoff?: BackoffOptions;
    readonly logger?: Logger;
    readonly telemetry?: TelemetrySink;
    /** Source of randomness in [0, 1). Default `Math.random`. */
    readonly random?: () => number;
    readonly onError?: (error: unknown, info: LoopErrorInfo) => void;
}

export interface StopOptions {
    /** Stop waiting for the in-flight run after this many ms. Default: wait indefinitely. */
    readonly drainTimeoutMs?: number;
}

export type LoopState = "stopped" | "idle" | "running" | "backoff" | "stopping";

const DEFAULT_BACKOFF: BackoffOptions = { initialMs: 1000, maxMs: 30_000, factor: 2 };

/**
 * Edge + level triggered work loop.
 * - Edge: `trigger()` runs promptly; triggers during a run coalesce into exactly one trailing run.
 * - Level: a jittered timer re-runs periodically to catch lost edges.
 * - Runs never overlap. Failures back off exponentially; the loop itself never dies.
 * `start()` performs an initial run immediately.
 */
export class HybridTriggerLoop {
    private readonly logger: Logger;
    private readonly telemetry: TelemetrySink;
    private readonly random: () => number;
    private readonly backoff: BackoffOptions;
    private readonly jitterRatio: number;

    private started = false;
    private stopping = false;
    private dirty = false;
    private waitingBackoff = false;
    private failures = 0;
    private generation = 0;
    private timer: ReturnType<typeof setTimeout> | undefined;
    private controller = new AbortController();
    private inFlight: Promise<void> | undefined;
    private stopPromise: Promise<void> | undefined;

    constructor(private readonly options: HybridTriggerLoopOptions) {
        this.logger = options.logger ?? noopLogger;
        this.telemetry = options.telemetry ?? noopTelemetry;
        this.random = options.random ?? Math.random;
        this.backoff = options.backoff ?? DEFAULT_BACKOFF;
        this.jitterRatio = options.jitterRatio ?? 0.2;
    }

    get state(): LoopState {
        if (this.stopping) return "stopping";
        if (!this.started) return "stopped";
        if (this.inFlight !== undefined) return "running";
        return this.waitingBackoff ? "backoff" : "idle";
    }

    /** `true` while a run is in flight. */
    get isRunning(): boolean {
        return this.inFlight !== undefined;
    }

    start(): void {
        if (this.started || this.stopping) return;
        this.started = true;
        this.generation += 1;
        this.controller = new AbortController();
        this.failures = 0;
        this.waitingBackoff = false;
        this.dirty = true;
        this.pump();
    }

    /** Edge signal: work is available now. */
    trigger(): void {
        if (!this.started || this.stopping) return;
        this.dirty = true;
        this.pump();
    }

    stop(options: StopOptions = {}): Promise<void> {
        if (this.stopPromise !== undefined) return this.stopPromise;
        if (!this.started) return Promise.resolve();
        this.stopping = true;
        this.clearTimer();
        this.controller.abort();
        const inFlight = this.inFlight;
        this.stopPromise = this.drain(inFlight, options.drainTimeoutMs).finally(() => {
            this.started = false;
            this.stopping = false;
            this.dirty = false;
            this.waitingBackoff = false;
            this.stopPromise = undefined;
        });
        return this.stopPromise;
    }

    private async drain(
        inFlight: Promise<void> | undefined,
        drainTimeoutMs: number | undefined,
    ): Promise<void> {
        if (inFlight === undefined) return;
        if (drainTimeoutMs === undefined) {
            await inFlight;
            return;
        }
        let timeout: ReturnType<typeof setTimeout> | undefined;
        const timedOut = new Promise<boolean>((resolve) => {
            timeout = setTimeout(() => resolve(true), drainTimeoutMs);
            timeout.unref?.();
        });
        const finished = inFlight.then(() => false);
        const expired = await Promise.race([finished, timedOut]);
        if (timeout !== undefined) clearTimeout(timeout);
        if (expired)
            this.logger.warn("loop drain timed out", { loop: this.options.name, drainTimeoutMs });
    }

    private pump(): void {
        if (
            !this.started ||
            this.stopping ||
            this.inFlight !== undefined ||
            this.waitingBackoff ||
            !this.dirty
        ) {
            return;
        }
        this.dirty = false;
        this.clearTimer();
        const generation = this.generation;
        const execution = this.execute(generation).finally(() => {
            if (this.inFlight === execution) this.inFlight = undefined;
        });
        this.inFlight = execution;
    }

    private async execute(generation: number): Promise<void> {
        const { name } = this.options;
        const startedAt = Date.now();
        let more = false;
        let failed = false;
        try {
            const result = await this.options.run(this.controller.signal);
            this.failures = 0;
            more = result?.more === true;
            this.telemetry.counter("meridian.loop.runs", 1, { loop: name });
        } catch (error) {
            failed = true;
            this.failures += 1;
            this.handleError(error);
        }
        this.telemetry.histogram("meridian.loop.run_duration_ms", Date.now() - startedAt, {
            loop: name,
        });

        if (generation !== this.generation || !this.started || this.stopping) return;
        this.inFlight = undefined;
        if (failed) {
            this.waitingBackoff = true;
            this.arm(this.backoffDelay(), () => {
                this.waitingBackoff = false;
                this.dirty = true;
                this.pump();
            });
            return;
        }
        if (more) this.dirty = true;
        if (this.dirty) {
            this.pump();
        } else {
            this.arm(this.levelDelay(), () => {
                this.dirty = true;
                this.pump();
            });
        }
    }

    private handleError(error: unknown): void {
        const retryable = !(error instanceof NonRetryableError);
        const info: LoopErrorInfo = {
            loop: this.options.name,
            consecutiveFailures: this.failures,
            nextDelayMs: this.backoffDelay(),
            retryable,
        };
        this.telemetry.counter("meridian.loop.errors", 1, { loop: this.options.name, retryable });
        const log = retryable ? this.logger.warn : this.logger.error;
        log.call(this.logger, "loop run failed", { ...info, error });
        try {
            this.options.onError?.(error, info);
        } catch (hookError) {
            this.logger.error("loop onError hook threw", {
                loop: this.options.name,
                error: hookError,
            });
        }
    }

    private backoffDelay(): number {
        const { initialMs, maxMs, factor } = this.backoff;
        return Math.min(maxMs, initialMs * factor ** Math.max(0, this.failures - 1));
    }

    private levelDelay(): number {
        const { levelIntervalMs } = this.options;
        const spread = (this.random() * 2 - 1) * this.jitterRatio;
        return Math.max(0, levelIntervalMs * (1 + spread));
    }

    private arm(delayMs: number, fire: () => void): void {
        this.clearTimer();
        this.timer = setTimeout(() => {
            this.timer = undefined;
            fire();
        }, delayMs);
        this.timer.unref?.();
    }

    private clearTimer(): void {
        if (this.timer !== undefined) clearTimeout(this.timer);
        this.timer = undefined;
    }
}
