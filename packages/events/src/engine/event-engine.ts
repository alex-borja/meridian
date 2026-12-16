import {
    HybridTriggerLoop,
    MeridianError,
    NonRetryableError,
    noopLogger,
    noopTelemetry,
} from "@meridian/core";
import type { EventDefinition } from "../definition/define-event.js";
import type { DispatchResult, EventEnvelope } from "../ports/envelope.js";
import { createStrategyRegistry } from "../strategies/registry.js";
import { mapWithConcurrency } from "./concurrency.js";
import { createDeadLetterApi } from "./dead-letter-api.js";
import { DeadLetterWriter } from "./dead-letter-writer.js";
import { DeferralCoordinator } from "./deferral-coordinator.js";
import { DeferralDrainer, type DrainerSettings } from "./deferral-drainer.js";
import type {
    EngineHealth,
    EventEngine,
    EventEngineOptions,
    EventHandler,
    ProcessBatchOptions,
    ProcessOptions,
} from "./engine-types.js";
import { EngineObserver } from "./engine-observer.js";
import { EnvelopePipeline } from "./envelope-pipeline.js";
import { HandlerRegistry } from "./handler-registry.js";
import { InboundDispatcher } from "./inbound-dispatcher.js";

type EngineState = "created" | "started" | "stopping" | "stopped";

function invalid(message: string): MeridianError {
    return new MeridianError(`createEventEngine: ${message}`, { code: "INVALID_ENGINE_OPTIONS" });
}

function positiveInt(label: string, value: number): number {
    if (!Number.isSafeInteger(value) || value < 1)
        throw invalid(`${label} must be a positive integer`);
    return value;
}

const defaultBackoff = (attempt: number): number =>
    Math.min(1_000 * 2 ** Math.max(0, attempt - 1), 60_000);

/** Composition root: wires the SRP modules and owns lifecycle (start/stop/health). */
export function createEventEngine<TTx>(options: EventEngineOptions<TTx>): EventEngine<TTx> {
    const { consumerId, storage } = options;
    if (typeof consumerId !== "string" || consumerId.length === 0 || consumerId.includes(":")) {
        throw invalid("consumerId must be a non-empty string without ':'");
    }
    if (!storage) throw invalid("storage is required");
    const policy = options.unknownEventPolicy ?? "dead_letter";
    if (!["dead_letter", "retryable_error", "ignore"].includes(policy))
        throw invalid(`unknown unknownEventPolicy "${policy}"`);
    const now = options.now ?? Date.now;
    const logger = options.logger ?? noopLogger;
    const maxAttempts = positiveInt("retry.maxAttempts", options.retry?.maxAttempts ?? 5);
    const deferral = options.deferral ?? {};
    const settings: DrainerSettings = {
        leaseMs: positiveInt("deferral.leaseMs", deferral.leaseMs ?? 30_000),
        batchSize: positiveInt("deferral.batchSize", deferral.batchSize ?? 50),
        concurrency: positiveInt("deferral.concurrency", deferral.concurrency ?? 4),
        maxAttempts: positiveInt("deferral.maxAttempts", deferral.maxAttempts ?? 10),
        backoff: options.retry?.backoff ?? defaultBackoff,
    };
    const levelIntervalMs = positiveInt(
        "deferral.levelIntervalMs",
        deferral.levelIntervalMs ?? 5_000,
    );

    const handlers = new HandlerRegistry<TTx>();
    const observer = new EngineObserver(
        consumerId,
        options.hooks ?? {},
        logger,
        options.telemetry ?? noopTelemetry,
    );
    const coordinator = new DeferralCoordinator(consumerId, storage, logger);
    const pipeline = new EnvelopePipeline({
        consumerId,
        storage,
        handlers,
        strategies: createStrategyRegistry(options.strategies),
        logger,
        ...(options.outbox ? { outbox: options.outbox } : {}),
    });
    const dispatcher = new InboundDispatcher({
        pipeline,
        coordinator,
        deadLetters: new DeadLetterWriter(consumerId, storage),
        observer,
        unknownEventPolicy: policy,
        now,
    });
    const drainer = new DeferralDrainer({
        consumerId,
        storage,
        dispatcher,
        coordinator,
        observer,
        logger,
        now,
        settings,
    });

    let state: EngineState = "created";
    let lastError: { message: string; at: number } | undefined;
    let unsubscribe: (() => Promise<void>) | undefined;
    let stopping: Promise<void> | undefined;
    const loop = new HybridTriggerLoop({
        name: `meridian-deferrals:${consumerId}`,
        levelIntervalMs,
        logger,
        ...(options.telemetry ? { telemetry: options.telemetry } : {}),
        run: async () => drainer.drainOnce(),
        onError: (error) => {
            lastError = {
                message: error instanceof Error ? error.message : String(error),
                at: now(),
            };
        },
    });

    const processEnvelope = async (
        envelope: EventEnvelope,
        processOptions: ProcessOptions = {},
    ): Promise<DispatchResult> => {
        const attempt = processOptions.attempt ?? 1;
        if (
            envelope === null ||
            typeof envelope !== "object" ||
            typeof envelope.messageId !== "string" ||
            envelope.messageId.length === 0
        ) {
            const startedAt = now();
            const error = new NonRetryableError("Envelope requires a non-empty messageId", {
                code: "INVALID_ENVELOPE",
            });
            const result: DispatchResult = {
                status: "rejected",
                messageId: "",
                type: String(envelope?.type ?? ""),
                reason: error.message,
                error,
            };
            await observer.decided(
                result,
                {
                    envelope: envelope ?? { messageId: "", type: "", payload: undefined },
                    source: "process",
                },
                startedAt,
                now(),
            );
            return result;
        }
        return dispatcher.dispatch({
            envelope,
            attempt,
            exhausted: attempt >= maxAttempts,
            source: "process",
        });
    };

    const engine: EventEngine<TTx> = {
        consumerId,
        handle<TType extends string, TPayload>(
            definition: EventDefinition<TType, TPayload>,
            handler: EventHandler<TPayload, TTx>,
        ) {
            handlers.register(definition, handler);
            return this;
        },
        process: processEnvelope,
        async processBatch(envelopes, batchOptions: ProcessBatchOptions = {}) {
            const itemOptions =
                batchOptions.attempt === undefined ? {} : { attempt: batchOptions.attempt };
            return mapWithConcurrency(
                envelopes,
                batchOptions.concurrency ?? 1,
                async (envelope) => {
                    try {
                        return await processEnvelope(envelope, itemOptions);
                    } catch (error) {
                        return {
                            status: "retryable_error",
                            messageId: envelope.messageId,
                            type: envelope.type,
                            error,
                        };
                    }
                },
            );
        },
        drainOnce: () => drainer.drainOnce(),
        deadLetters: createDeadLetterApi(consumerId, storage.deadLetters, dispatcher),
        async start() {
            if (state === "started") return;
            if (state !== "created")
                throw new MeridianError("EventEngine was stopped and cannot restart", {
                    code: "ENGINE_STOPPED",
                });
            state = "started";
            if (storage.notifier)
                unsubscribe = await storage.notifier.subscribe(coordinator.channel, () =>
                    loop.trigger(),
                );
            loop.start();
        },
        stop(stopOptions = {}) {
            if (stopping) return stopping;
            if (state === "stopped") return Promise.resolve();
            state = "stopping";
            stopping = (async () => {
                try {
                    await loop.stop(
                        stopOptions.drainTimeoutMs === undefined
                            ? {}
                            : { drainTimeoutMs: stopOptions.drainTimeoutMs },
                    );
                    await unsubscribe?.();
                    await storage.notifier?.close();
                } finally {
                    unsubscribe = undefined;
                    state = "stopped";
                }
            })();
            return stopping;
        },
        health(): EngineHealth {
            const drainerState = loop.state;
            const status =
                state !== "started" ? "stopped" : drainerState === "backoff" ? "degraded" : "ok";
            return lastError
                ? { status, drainer: drainerState, lastError }
                : { status, drainer: drainerState };
        },
    };
    return engine;
}
