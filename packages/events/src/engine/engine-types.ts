import type { Logger, LoopState, TelemetrySink } from "@meridian/core";
import type { EventDefinition } from "../definition/define-event.js";
import type { DeadLetterPage, DeadLetterRecord } from "../ports/dead-letters.js";
import type { DispatchResult, EventEnvelope } from "../ports/envelope.js";
import type { EventStorage } from "../ports/storage.js";
import type { OutboxMessage, OutboxWriter } from "../outbox/writer.js";
import type { StrategyOverrides } from "../strategies/registry.js";

/** Handler context; `tx` is the ONE domain transaction shared with every Meridian store. */
export interface HandlerContext<TTx> {
    readonly tx: TTx;
    /** RAW envelope as delivered (payload pre-upcast). */
    readonly envelope: EventEnvelope;
    readonly messageId: string;
    /** 1-based delivery attempt (deferral claims count as attempts). */
    readonly attempt: number;
    readonly logger: Logger;
    /** Rolls the domain tx back and parks the event until `key` is fulfilled. Never returns. */
    deferUntil(key: string, reason?: string): never;
    /** Queues `key`; it is fulfilled in the same tx, after the handler, iff the tx commits. */
    fulfill(key: string): void;
    /**
     * Appends to the transactional outbox (requires `EventEngineOptions.outbox`, else throws
     * `OUTBOX_NOT_CONFIGURED`). `tx` defaults to `ctx.tx`, so the messages commit or roll back
     * with the handler's domain writes. An array is ONE batched `publishMany`. Resolves message ids.
     */
    publish(
        messages: OutboxMessage | readonly OutboxMessage[],
        options?: { readonly tx?: TTx },
    ): Promise<readonly string[]>;
}

export type EventHandler<TPayload, TTx> = (
    payload: TPayload,
    ctx: HandlerContext<TTx>,
) => Promise<void> | void;

/** Where a dispatch originated. */
export type DispatchSource = "process" | "deferral" | "replay";

export interface DispatchInfo {
    readonly envelope: EventEnvelope;
    readonly source: DispatchSource;
}

/** Post-decision hooks. Errors are caught and logged; they never change results or committed state. */
export interface EngineHooks {
    onDecision?(result: DispatchResult, info: DispatchInfo): void | Promise<void>;
    onError?(error: unknown, result: DispatchResult, info: DispatchInfo): void | Promise<void>;
    onDeferred?(result: DispatchResult, info: DispatchInfo): void | Promise<void>;
    onDeadLetter?(record: DeadLetterRecord, info: DispatchInfo): void | Promise<void>;
}

export interface RetryOptions {
    /** Attempts before a retryable failure is dead-lettered. Default 5. */
    readonly maxAttempts?: number;
    /** Delay (ms) before deferral attempt `attempt + 1` after a retryable failure. */
    readonly backoff?: (attempt: number) => number;
}

export interface DeferralOptions {
    /** Lease per claimed deferral. Default 30_000. */
    readonly leaseMs?: number;
    /** Claim batch size. Default 50. */
    readonly batchSize?: number;
    /** Records processed in parallel per batch. Default 4. */
    readonly concurrency?: number;
    /** Level-sweep interval. Default 5_000. */
    readonly levelIntervalMs?: number;
    /** Claims (incl. re-defers) after which a failing deferral is dead-lettered. Default 10. */
    readonly maxAttempts?: number;
}

/** What to do with an envelope whose `type` has no registered handler. */
export type UnknownEventPolicy = "dead_letter" | "retryable_error" | "ignore";

export interface EventEngineOptions<TTx> {
    /** Non-empty, no ':'. Scopes inbox, watermarks, locks, deferrals and DLQ. */
    readonly consumerId: string;
    readonly storage: EventStorage<TTx>;
    readonly strategies?: StrategyOverrides<TTx>;
    readonly hooks?: EngineHooks;
    readonly logger?: Logger;
    readonly telemetry?: TelemetrySink;
    readonly retry?: RetryOptions;
    readonly deferral?: DeferralOptions;
    /** Clock (epoch ms). Default `Date.now`. */
    readonly now?: () => number;
    /** Default "dead_letter". "ignore" resolves `ignored` without touching storage. */
    readonly unknownEventPolicy?: UnknownEventPolicy;
    /** Opt-in transactional outbox behind `ctx.publish` (e.g. `createOutboxWriter({ store })`). */
    readonly outbox?: OutboxWriter<TTx>;
}

export interface ProcessOptions {
    /** Broker delivery attempt (1-based). At `retry.maxAttempts` a retryable failure dead-letters. */
    readonly attempt?: number;
}

export interface ProcessBatchOptions extends ProcessOptions {
    /** Default 1 (sequential). */
    readonly concurrency?: number;
}

export interface DrainResult {
    readonly claimed: number;
    readonly more: boolean;
}

export interface EngineHealth {
    readonly status: "ok" | "degraded" | "stopped";
    readonly drainer: LoopState;
    readonly lastError?: { readonly message: string; readonly at: number };
}

export interface ReplayBatchInput {
    /** Explicit DLQ record ids; otherwise the oldest `limit` not-yet-replayed records. */
    readonly ids?: readonly string[];
    /** Default 50. */
    readonly limit?: number;
}

export interface ReplayBatchItem {
    readonly id: string;
    readonly result: DispatchResult;
}

export interface DeadLetterApi {
    list(input?: { readonly limit?: number; readonly cursor?: string }): Promise<DeadLetterPage>;
    get(id: string): Promise<DeadLetterRecord | undefined>;
    /** Re-dispatches the stored RAW envelope (upcast + validate + strategy + handler); marks replayed on success. */
    replay(id: string): Promise<DispatchResult>;
    /** Never throws per item; each failure becomes a `retryable_error` result. */
    replayBatch(input?: ReplayBatchInput): Promise<ReplayBatchItem[]>;
    delete(id: string): Promise<boolean>;
}

export interface EventEngine<TTx> {
    readonly consumerId: string;
    /** Registers the handler for `definition.type`; throws on duplicates. */
    handle<TType extends string, TPayload>(
        definition: EventDefinition<TType, TPayload>,
        handler: EventHandler<TPayload, TTx>,
    ): this;
    /** Never throws: every failure maps to a `DispatchResult`. */
    process(envelope: EventEnvelope, options?: ProcessOptions): Promise<DispatchResult>;
    /** Order-preserving results; per-item isolation. */
    processBatch(
        envelopes: readonly EventEnvelope[],
        options?: ProcessBatchOptions,
    ): Promise<DispatchResult[]>;
    /** One deterministic drainer pass (tests, serverless/cron). */
    drainOnce(): Promise<DrainResult>;
    readonly deadLetters: DeadLetterApi;
    /** Starts the deferral drainer and subscribes to the wake channel. */
    start(): Promise<void>;
    /** Drains in-flight work, unsubscribes and closes the notifier. Idempotent; the engine cannot restart. */
    stop(options?: { readonly drainTimeoutMs?: number }): Promise<void>;
    health(): EngineHealth;
}
