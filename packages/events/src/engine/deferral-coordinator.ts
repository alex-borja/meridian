import type { Logger } from "@meridian/core";
import type { DeferralRecord } from "../ports/deferrals.js";
import type { EventEnvelope } from "../ports/envelope.js";
import type { EventStorage } from "../ports/storage.js";

/** Notifier channel the drainer of `consumerId` listens on. */
export function deferralChannel(consumerId: string): string {
    return `meridian_deferrals:${consumerId}`;
}

/**
 * Deferral-coordination module. Persists RAW envelopes after the domain tx rolled
 * back and closes the lost-wakeup window: a fulfillment that committed between the
 * rollback and the insert (invisible to both sides) is caught by the post-schedule
 * level re-check, which re-fulfills the key in a fresh tx.
 */
export class DeferralCoordinator<TTx> {
    readonly #consumerId: string;
    readonly #storage: EventStorage<TTx>;
    readonly #logger: Logger;
    readonly #channel: string;

    constructor(consumerId: string, storage: EventStorage<TTx>, logger: Logger) {
        this.#consumerId = consumerId;
        this.#storage = storage;
        this.#logger = logger;
        this.#channel = deferralChannel(consumerId);
    }

    get channel(): string {
        return this.#channel;
    }

    /**
     * `envelope` MUST be the RAW (pre-upcast) envelope so replays upcast exactly once.
     * `reviveDead` (DLQ replay only) resets an already-DEAD deferral instead of returning it as-is.
     */
    async schedule(
        envelope: EventEnvelope,
        waitingFor: string,
        reason: string,
        reviveDead = false,
    ): Promise<DeferralRecord> {
        const { record } = await this.#storage.deferrals.schedule({
            consumerId: this.#consumerId,
            envelope,
            waitingFor,
            reason,
            ...(reviveDead ? { reviveDead } : {}),
        });
        if (record.state === "PARKED" && record.waitingFor !== undefined)
            await this.recheck(record.waitingFor);
        await this.notify();
        return record;
    }

    /** Level re-check: if `key` is already fulfilled, re-fulfill it so parked waiters move to PENDING. */
    async recheck(key: string): Promise<boolean> {
        const deferrals = this.#storage.deferrals;
        if (!(await deferrals.isFulfilled(this.#consumerId, key))) return false;
        const woken = await this.#storage.transactions.withTransaction((tx) =>
            deferrals.fulfill(tx, this.#consumerId, [key]),
        );
        this.#logger.debug("meridian: post-schedule re-check woke deferrals", {
            consumerId: this.#consumerId,
            key,
            woken,
        });
        return true;
    }

    /** Best-effort edge wakeup; level sweeps cover losses. */
    async notify(): Promise<void> {
        const notifier = this.#storage.notifier;
        if (!notifier) return;
        try {
            await notifier.notify(this.#channel);
        } catch (error) {
            this.#logger.warn("meridian: wake notify failed", { channel: this.#channel, error });
        }
    }
}
