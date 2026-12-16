import type { Logger, TelemetrySink } from "@meridian/core";
import type { DeadLetterRecord } from "../ports/dead-letters.js";
import type { DispatchResult } from "../ports/envelope.js";
import type { DispatchInfo, EngineHooks } from "./engine-types.js";

/**
 * Lifecycle/hooks module: telemetry counters per status and isolated hook calls.
 * Runs only after the decision is final (post-commit); hook failures are logged, never propagated.
 */
export class EngineObserver {
    readonly #consumerId: string;
    readonly #hooks: EngineHooks;
    readonly #logger: Logger;
    readonly #telemetry: TelemetrySink;

    constructor(consumerId: string, hooks: EngineHooks, logger: Logger, telemetry: TelemetrySink) {
        this.#consumerId = consumerId;
        this.#hooks = hooks;
        this.#logger = logger;
        this.#telemetry = telemetry;
    }

    async decided(
        result: DispatchResult,
        info: DispatchInfo,
        startedAt: number,
        finishedAt: number,
    ): Promise<void> {
        const attributes = {
            consumer: this.#consumerId,
            type: result.type,
            status: result.status,
            source: info.source,
        };
        this.#safe(() => this.#telemetry.counter("meridian.events.dispatch", 1, attributes));
        this.#safe(() =>
            this.#telemetry.histogram(
                "meridian.events.dispatch.duration_ms",
                finishedAt - startedAt,
                attributes,
            ),
        );
        if (
            result.status === "retryable_error" ||
            result.status === "dead_lettered" ||
            result.status === "rejected"
        ) {
            this.#logger.warn("meridian: event not applied", {
                consumerId: this.#consumerId,
                messageId: result.messageId,
                type: result.type,
                status: result.status,
                reason: result.reason,
            });
        }
        if (result.status === "deferred")
            await this.#hook("onDeferred", () => this.#hooks.onDeferred?.(result, info));
        if (result.error !== undefined) {
            const error = result.error;
            await this.#hook("onError", () => this.#hooks.onError?.(error, result, info));
        }
        await this.#hook("onDecision", () => this.#hooks.onDecision?.(result, info));
    }

    async deadLettered(record: DeadLetterRecord, info: DispatchInfo): Promise<void> {
        this.#safe(() =>
            this.#telemetry.counter("meridian.events.dead_letter", 1, {
                consumer: this.#consumerId,
                type: record.type,
            }),
        );
        await this.#hook("onDeadLetter", () => this.#hooks.onDeadLetter?.(record, info));
    }

    count(name: string, attributes: Readonly<Record<string, string>> = {}): void {
        this.#safe(() =>
            this.#telemetry.counter(name, 1, { consumer: this.#consumerId, ...attributes }),
        );
    }

    async #hook(name: keyof EngineHooks, call: () => void | Promise<void>): Promise<void> {
        try {
            await call();
        } catch (error) {
            this.#logger.error(`meridian: ${name} hook threw (ignored)`, {
                consumerId: this.#consumerId,
                error,
            });
        }
    }

    #safe(call: () => void): void {
        try {
            call();
        } catch (error) {
            this.#logger.error("meridian: telemetry sink threw (ignored)", { error });
        }
    }
}
