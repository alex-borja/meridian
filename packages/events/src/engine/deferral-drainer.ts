import type { Logger } from "@meridian/core";
import type { DeferralRecord } from "../ports/deferrals.js";
import type { DispatchResult } from "../ports/envelope.js";
import type { EventStorage } from "../ports/storage.js";
import { mapWithConcurrency } from "./concurrency.js";
import { describeError } from "./dead-letter-writer.js";
import type { DeferralCoordinator } from "./deferral-coordinator.js";
import type { DrainResult } from "./engine-types.js";
import type { EngineObserver } from "./engine-observer.js";
import type { InboundDispatcher } from "./inbound-dispatcher.js";

export interface DrainerSettings {
    readonly leaseMs: number;
    readonly batchSize: number;
    readonly concurrency: number;
    readonly maxAttempts: number;
    readonly backoff: (attempt: number) => number;
}

export interface DrainerDeps<TTx> {
    readonly consumerId: string;
    readonly storage: EventStorage<TTx>;
    readonly dispatcher: InboundDispatcher<TTx>;
    readonly coordinator: DeferralCoordinator<TTx>;
    readonly observer: EngineObserver;
    readonly logger: Logger;
    readonly now: () => number;
    readonly settings: DrainerSettings;
}

/**
 * Claims due deferrals and re-dispatches their RAW envelopes through the normal pipeline
 * (the original inbox claim was rolled back on defer, so the inbox still dedupes).
 * Every settlement is lease-fenced; a lost lease is logged and counted, never re-applied.
 */
export class DeferralDrainer<TTx> {
    readonly #deps: DrainerDeps<TTx>;

    constructor(deps: DrainerDeps<TTx>) {
        this.#deps = deps;
    }

    async drainOnce(): Promise<DrainResult> {
        const { storage, consumerId, settings, now } = this.#deps;
        const records = await storage.deferrals.claim({
            consumerId,
            limit: settings.batchSize,
            leaseMs: settings.leaseMs,
            now: now(),
        });
        await mapWithConcurrency(records, settings.concurrency, (record) =>
            this.#processSafely(record),
        );
        return { claimed: records.length, more: records.length >= settings.batchSize };
    }

    async #processSafely(record: DeferralRecord): Promise<void> {
        try {
            await this.#process(record);
        } catch (error) {
            // Settlement storage failure: the lease expires and the record is reclaimed.
            this.#deps.logger.error("meridian: deferral settlement failed", {
                deferralId: record.id,
                error,
            });
        }
    }

    async #process(record: DeferralRecord): Promise<void> {
        const { storage, coordinator, dispatcher, settings, now } = this.#deps;
        const token = record.leaseToken;
        if (token === undefined) return;
        const deferrals = storage.deferrals;
        let fenced = true;
        const result = await dispatcher.dispatch({
            envelope: record.envelope,
            attempt: record.attempts,
            exhausted: record.attempts >= settings.maxAttempts,
            source: "deferral",
            onDefer: async (waitingFor, reason): Promise<DispatchResult> => {
                fenced = await deferrals.reschedule(record.id, token, {
                    availableAt: now(),
                    waitingFor,
                });
                if (fenced) await coordinator.recheck(waitingFor);
                return {
                    status: "deferred",
                    messageId: record.messageId,
                    type: record.type,
                    reason,
                    waitingFor,
                };
            },
        });
        switch (result.status) {
            case "deferred":
                break;
            case "dead_lettered":
                fenced = await deferrals.dead(
                    record.id,
                    token,
                    describeError(result.error ?? result.reason),
                );
                break;
            case "retryable_error":
                fenced = await deferrals.reschedule(record.id, token, {
                    availableAt: now() + Math.max(0, settings.backoff(record.attempts)),
                    error: describeError(result.error ?? result.reason),
                });
                break;
            default:
                fenced = await deferrals.complete(record.id, token);
        }
        if (!fenced) this.#leaseLost(record, result);
    }

    #leaseLost(record: DeferralRecord, result: DispatchResult): void {
        this.#deps.observer.count("meridian.events.deferral.lease_lost", { type: record.type });
        this.#deps.logger.warn(
            "meridian: deferral lease lost; settlement skipped (inbox dedup prevents double-apply)",
            {
                deferralId: record.id,
                messageId: record.messageId,
                status: result.status,
            },
        );
    }
}
