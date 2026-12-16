import {
    HybridTriggerLoop,
    MeridianError,
    noopLogger,
    noopTelemetry,
    type Logger,
    type LoopState,
    type TelemetrySink,
} from "@meridian/core";
import type { OutboxRecord, OutboxSettlement, OutboxStore } from "../ports/outbox.js";
import type { WakeNotifier } from "../ports/wake-notifier.js";
import { assertStream, DEFAULT_OUTBOX_STREAM, outboxChannel } from "./writer.js";

/**
 * Per-record result of `deliverBatch`, index-aligned with its input.
 * - `delivered`: the broker accepted it.
 * - `retry`: transient failure; re-claimed after `delayMs` (default: relay backoff).
 * - `dead`: permanent failure; never re-claimed.
 */
export type DeliveryOutcome =
    | { readonly status: "delivered" }
    | { readonly status: "retry"; readonly error?: unknown; readonly delayMs?: number }
    | { readonly status: "dead"; readonly error: unknown };

/**
 * Broker-agnostic delivery callback. Resolve one outcome per record, same order. Missing
 * outcomes, or a rejection of the whole call, mark the affected records `retry`.
 */
export type DeliverBatch = (
    records: readonly OutboxRecord[],
    signal: AbortSignal,
) => Promise<readonly DeliveryOutcome[]>;

export interface OutboxRelayOptions {
    /** Only `claim` + `settle` are used (no transaction type needed). */
    readonly store: Pick<OutboxStore<unknown>, "claim" | "settle">;
    readonly deliverBatch: DeliverBatch;
    /** Default `"default"`. */
    readonly stream?: string;
    /** Edge wakeups on `outboxChannel(stream)`; without it the relay relies on level sweeps. */
    readonly notifier?: WakeNotifier;
    /** Claim batch size. Default 100. */
    readonly batchSize?: number;
    /** Lease per claimed batch; must exceed the slowest `deliverBatch`. Default 30_000. */
    readonly leaseMs?: number;
    /** Level-sweep interval. Default 5_000. */
    readonly levelIntervalMs?: number;
    /** Claims after which a retried record is marked DEAD. Default 10. */
    readonly maxAttempts?: number;
    /** Delay (ms) before re-claiming after failed attempt `attempt`. Default `min(60s, 1s * 2^(attempt-1))`. */
    readonly retryBackoff?: (attempt: number) => number;
    readonly logger?: Logger;
    readonly telemetry?: TelemetrySink;
    /** Clock (epoch ms). Default `Date.now`. */
    readonly now?: () => number;
}

export interface RelayResult {
    readonly claimed: number;
    readonly delivered: number;
    readonly retried: number;
    readonly dead: number;
    /** `true` when the batch was full (more work is likely available). */
    readonly more: boolean;
}

export interface OutboxRelay {
    readonly stream: string;
    /** One deterministic claim -> deliver -> settle pass (tests, serverless/cron). */
    relayOnce(signal?: AbortSignal): Promise<RelayResult>;
    /** Subscribes to the wake channel and starts the edge + level loop. */
    start(): Promise<void>;
    /** Unsubscribes and drains the in-flight batch. Never closes the shared notifier. */
    stop(options?: { readonly drainTimeoutMs?: number }): Promise<void>;
    readonly state: LoopState;
}

function errorText(error: unknown): string {
    if (error instanceof Error) return error.message;
    return typeof error === "string" ? error : (JSON.stringify(error) ?? String(error));
}

function positiveInt(name: string, value: number): number {
    if (!Number.isInteger(value) || value < 1) {
        throw new MeridianError(`${name} must be a positive integer`, { code: "CONFIG_INVALID" });
    }
    return value;
}

const defaultBackoff = (attempt: number): number =>
    Math.min(60_000, 1000 * 2 ** Math.max(0, attempt - 1));

/** Outbox relay (FR-7 / NFR-2): edge wake + jittered level sweep via `HybridTriggerLoop`. */
export function createOutboxRelay(options: OutboxRelayOptions): OutboxRelay {
    const stream = options.stream ?? DEFAULT_OUTBOX_STREAM;
    assertStream(stream);
    const batchSize = positiveInt("batchSize", options.batchSize ?? 100);
    const leaseMs = positiveInt("leaseMs", options.leaseMs ?? 30_000);
    const maxAttempts = positiveInt("maxAttempts", options.maxAttempts ?? 10);
    const backoff = options.retryBackoff ?? defaultBackoff;
    const logger = options.logger ?? noopLogger;
    const telemetry = options.telemetry ?? noopTelemetry;
    const now = options.now ?? Date.now;
    const { store, deliverBatch, notifier } = options;
    const tags = { stream };

    const settlementFor = (
        record: OutboxRecord,
        outcome: DeliveryOutcome | undefined,
        at: number,
    ): OutboxSettlement => {
        const base = { id: record.id, leaseToken: record.leaseToken };
        if (outcome?.status === "delivered") return { ...base, outcome: "delivered" };
        if (outcome?.status === "dead")
            return { ...base, outcome: "dead", error: errorText(outcome.error) };
        const error =
            outcome === undefined
                ? "deliverBatch returned no outcome"
                : errorText(outcome.error ?? "retry requested");
        if (record.attempts >= maxAttempts) {
            return {
                ...base,
                outcome: "dead",
                error: `max attempts (${maxAttempts}) exceeded: ${error}`,
            };
        }
        const delayMs = Math.max(0, outcome?.delayMs ?? backoff(record.attempts));
        return { ...base, outcome: "retry", availableAt: at + delayMs, error };
    };

    async function relayOnce(
        signal: AbortSignal = new AbortController().signal,
    ): Promise<RelayResult> {
        const records = await store.claim({ stream, limit: batchSize, leaseMs, now: now() });
        if (records.length === 0)
            return { claimed: 0, delivered: 0, retried: 0, dead: 0, more: false };
        let outcomes: readonly (DeliveryOutcome | undefined)[];
        try {
            outcomes = await deliverBatch(records, signal);
            if (!Array.isArray(outcomes) || outcomes.length !== records.length) {
                logger.warn("outbox deliverBatch returned a mismatched outcome count", {
                    stream,
                    expected: records.length,
                    received: Array.isArray(outcomes) ? outcomes.length : 0,
                });
                if (!Array.isArray(outcomes)) outcomes = [];
            }
        } catch (error) {
            logger.warn("outbox deliverBatch threw; retrying the whole batch", {
                stream,
                error: errorText(error),
            });
            outcomes = records.map(() => ({ status: "retry", error }) as const);
        }
        const at = now();
        const settlements = records.map((record, index) =>
            settlementFor(record, outcomes[index], at),
        );
        const applied = await store.settle(settlements, at);
        if (applied < settlements.length) {
            logger.warn("outbox settlements fenced by an expired lease", {
                stream,
                fenced: settlements.length - applied,
            });
        }
        const count = (o: OutboxSettlement["outcome"]) =>
            settlements.filter((s) => s.outcome === o).length;
        const result: RelayResult = {
            claimed: records.length,
            delivered: count("delivered"),
            retried: count("retry"),
            dead: count("dead"),
            more: records.length >= batchSize,
        };
        telemetry.counter("meridian.outbox.delivered", result.delivered, tags);
        if (result.retried > 0) telemetry.counter("meridian.outbox.retried", result.retried, tags);
        if (result.dead > 0) {
            telemetry.counter("meridian.outbox.dead", result.dead, tags);
            logger.error("outbox records marked DEAD", {
                stream,
                ids: settlements.filter((s) => s.outcome === "dead").map((s) => s.id),
            });
        }
        return result;
    }

    const loop = new HybridTriggerLoop({
        name: `outbox-relay:${stream}`,
        levelIntervalMs: options.levelIntervalMs ?? 5_000,
        logger,
        telemetry,
        run: async (signal) => ({ more: (await relayOnce(signal)).more }),
    });
    let unsubscribe: (() => Promise<void>) | undefined;
    let starting: Promise<void> | undefined;

    return {
        stream,
        relayOnce,
        get state() {
            return loop.state;
        },
        start() {
            starting ??= (async () => {
                if (notifier) {
                    try {
                        unsubscribe = await notifier.subscribe(outboxChannel(stream), () =>
                            loop.trigger(),
                        );
                    } catch (error) {
                        logger.warn("outbox relay could not subscribe; using level sweeps only", {
                            stream,
                            error: errorText(error),
                        });
                    }
                }
                loop.start();
            })();
            return starting;
        },
        async stop(stopOptions = {}) {
            await starting?.catch(() => undefined);
            const off = unsubscribe;
            unsubscribe = undefined;
            starting = undefined;
            await off?.().catch(() => undefined);
            await loop.stop(stopOptions);
        },
    };
}
