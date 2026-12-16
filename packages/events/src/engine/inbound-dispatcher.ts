import { NonRetryableError } from "@meridian/core";
import type { DispatchResult, EventEnvelope } from "../ports/envelope.js";
import type { DeadLetterWriter } from "./dead-letter-writer.js";
import type { DeferralCoordinator } from "./deferral-coordinator.js";
import type { DispatchSource, UnknownEventPolicy } from "./engine-types.js";
import type { EngineObserver } from "./engine-observer.js";
import type { EnvelopePipeline } from "./envelope-pipeline.js";

export interface DispatchRequest {
    readonly envelope: EventEnvelope;
    readonly attempt: number;
    /** When true a retryable failure is dead-lettered (attempt budget exhausted). */
    readonly exhausted: boolean;
    readonly source: DispatchSource;
    /** Persists a defer decision. Defaults to scheduling a new deferral with the RAW envelope. */
    readonly onDefer?: (waitingFor: string, reason: string) => Promise<DispatchResult>;
}

export interface DispatcherDeps<TTx> {
    readonly pipeline: EnvelopePipeline<TTx>;
    readonly coordinator: DeferralCoordinator<TTx>;
    readonly deadLetters: DeadLetterWriter<TTx>;
    readonly observer: EngineObserver;
    readonly unknownEventPolicy: UnknownEventPolicy;
    readonly now: () => number;
}

/** Maps a pipeline outcome to a final `DispatchResult` (defer persistence, DLQ, hooks). Never throws. */
export class InboundDispatcher<TTx> {
    readonly #deps: DispatcherDeps<TTx>;

    constructor(deps: DispatcherDeps<TTx>) {
        this.#deps = deps;
    }

    async dispatch(request: DispatchRequest): Promise<DispatchResult> {
        const { envelope } = request;
        const startedAt = this.#deps.now();
        let result: DispatchResult;
        try {
            result = await this.#settle(request);
        } catch (error) {
            // Storage failure while persisting a deferral / dead letter: let the transport redeliver.
            result = {
                status: "retryable_error",
                messageId: envelope.messageId,
                type: envelope.type,
                reason: "settlement failed",
                error,
            };
        }
        await this.#deps.observer.decided(
            result,
            { envelope, source: request.source },
            startedAt,
            this.#deps.now(),
        );
        return result;
    }

    async #settle(request: DispatchRequest): Promise<DispatchResult> {
        const { envelope, source } = request;
        const { pipeline, coordinator, unknownEventPolicy } = this.#deps;
        const base = { messageId: envelope.messageId, type: envelope.type };
        const outcome = await pipeline.execute(envelope, request.attempt);
        switch (outcome.kind) {
            case "applied":
                if (outcome.fulfilled.length > 0) await coordinator.notify();
                return { ...base, status: "applied" };
            case "skipped":
                return { ...base, status: outcome.status, reason: outcome.reason };
            case "deferred": {
                if (request.onDefer) return request.onDefer(outcome.waitingFor, outcome.reason);
                const record = await coordinator.schedule(
                    envelope,
                    outcome.waitingFor,
                    outcome.reason,
                    source === "replay",
                );
                if (record.state === "DEAD") {
                    // Live redelivery of a deferral that already exhausted/poisoned (and sits in the DLQ):
                    // ack so the transport stops spinning; recovery is `deadLetters.replay`, which revives it.
                    return {
                        ...base,
                        status: "dead_lettered",
                        reason: `deferral ${record.id} is DEAD; replay it from the dead-letter queue`,
                    };
                }
                return {
                    ...base,
                    status: "deferred",
                    reason: outcome.reason,
                    waitingFor: record.waitingFor ?? outcome.waitingFor,
                };
            }
            case "unknown_type": {
                const reason = `no handler registered for "${envelope.type}"`;
                if (unknownEventPolicy === "ignore") return { ...base, status: "ignored", reason };
                const error = new NonRetryableError(reason, { code: "UNKNOWN_EVENT_TYPE" });
                if (unknownEventPolicy === "retryable_error")
                    return { ...base, status: "retryable_error", reason, error };
                return this.#deadLetter(envelope, reason, error, source);
            }
            case "failed": {
                const reason =
                    outcome.error instanceof Error ? outcome.error.message : "handler failed";
                const poison = outcome.error instanceof NonRetryableError;
                if (poison || request.exhausted) {
                    return this.#deadLetter(
                        envelope,
                        poison ? reason : `attempts exhausted: ${reason}`,
                        outcome.error,
                        source,
                    );
                }
                return { ...base, status: "retryable_error", reason, error: outcome.error };
            }
        }
    }

    async #deadLetter(
        envelope: EventEnvelope,
        reason: string,
        error: unknown,
        source: DispatchSource,
    ): Promise<DispatchResult> {
        const base = { messageId: envelope.messageId, type: envelope.type };
        const written = await this.#deps.deadLetters.write(envelope, reason, error);
        if (written.kind === "duplicate")
            return { ...base, status: "duplicate", reason: "committed by a concurrent delivery" };
        await this.#deps.observer.deadLettered(written.record, { envelope, source });
        return { ...base, status: "dead_lettered", reason, error };
    }
}
