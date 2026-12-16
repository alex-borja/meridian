import { MeridianError } from "@meridian/core";
import type {
    DeadLetterStore,
    DeferralStore,
    EventStorage,
    TransactionProvider,
} from "@meridian/events/ports";

/** Thrown by an armed chaos transaction AFTER the handler ran, so the tx rolls back (crash before commit/ack). */
export class SimulatedCrashError extends MeridianError {
    constructor() {
        super("meridian chaos: simulated process crash before commit", {
            code: "CHAOS_SIMULATED_CRASH",
        });
        this.name = "SimulatedCrashError";
    }
}

export interface OpenDeferrals {
    /** `messageId -> waitingFor` of records still PARKED. */
    readonly parked: readonly (readonly [string, string])[];
    /** Epoch ms at which the earliest PENDING / lease-expired record becomes claimable. */
    readonly nextDueAt: number | undefined;
}

/**
 * Shared fault + observation state of one chaos run. `wrap` returns a storage whose
 * transactions can be armed to crash and whose deferrals / dead letters are tracked so the
 * harness knows when the run is quiescent and what is stuck.
 */
export class ChaosProbe {
    #armed = false;
    #fired = false;
    #wrapped = 0;
    readonly #deferrals = new Map<string, DeferralStore<unknown>>();
    readonly #deadLettered = new Set<string>();

    get wrapped(): boolean {
        return this.#wrapped > 0;
    }

    /** The next transaction whose body resolves throws `SimulatedCrashError` instead of committing. */
    armCrash(): void {
        this.#armed = true;
        this.#fired = false;
    }

    /** Disarms; resolves whether the armed crash actually fired. */
    disarm(): boolean {
        const fired = this.#fired;
        this.#armed = false;
        this.#fired = false;
        return fired;
    }

    get deadLettered(): readonly string[] {
        return [...this.#deadLettered].sort();
    }

    wrap<S extends EventStorage<unknown>>(storage: S): S {
        this.#wrapped += 1;
        const transactions = this.#wrapTransactions(storage.transactions);
        const deferrals = this.#wrapDeferrals(storage.deferrals);
        const deadLetters = this.#wrapDeadLetters(storage.deadLetters);
        const wrapped: S = Object.create(storage);
        Object.defineProperties(wrapped, {
            transactions: { value: transactions, enumerable: true },
            deferrals: { value: deferrals, enumerable: true },
            deadLetters: { value: deadLetters, enumerable: true },
        });
        return wrapped;
    }

    async openDeferrals(): Promise<OpenDeferrals> {
        const parked: [string, string][] = [];
        let nextDueAt: number | undefined;
        for (const [id, store] of this.#deferrals) {
            const record = await store.get(id);
            if (!record || record.state === "DEAD") {
                this.#deferrals.delete(id);
                continue;
            }
            if (record.state === "PARKED") {
                parked.push([record.messageId, record.waitingFor ?? "?"]);
                continue;
            }
            const due =
                record.state === "CLAIMED"
                    ? (record.leaseExpiresAt ?? record.availableAt)
                    : record.availableAt;
            nextDueAt = nextDueAt === undefined ? due : Math.min(nextDueAt, due);
        }
        parked.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
        return { parked, nextDueAt };
    }

    #wrapTransactions(inner: TransactionProvider<unknown>): TransactionProvider<unknown> {
        return {
            withTransaction: <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => {
                if (!this.#armed) return inner.withTransaction(fn);
                this.#armed = false;
                return inner.withTransaction(async (tx): Promise<T> => {
                    await fn(tx);
                    this.#fired = true;
                    throw new SimulatedCrashError();
                });
            },
        };
    }

    #wrapDeferrals(inner: DeferralStore<unknown>): DeferralStore<unknown> {
        const track = (id: string) => void this.#deferrals.set(id, inner);
        return {
            schedule: async (input) => {
                const result = await inner.schedule(input);
                track(result.record.id);
                return result;
            },
            fulfill: (tx, consumerId, keys) => inner.fulfill(tx, consumerId, keys),
            isFulfilled: (consumerId, key) => inner.isFulfilled(consumerId, key),
            claim: async (input) => {
                const records = await inner.claim(input);
                for (const record of records) track(record.id);
                return records;
            },
            complete: (id, token) => inner.complete(id, token),
            reschedule: (id, token, input) => inner.reschedule(id, token, input),
            dead: (id, token, error) => inner.dead(id, token, error),
            get: (id) => inner.get(id),
        };
    }

    #wrapDeadLetters(inner: DeadLetterStore): DeadLetterStore {
        return {
            upsert: async (input) => {
                const record = await inner.upsert(input);
                this.#deadLettered.add(record.messageId);
                return record;
            },
            get: (id) => inner.get(id),
            list: (input) => inner.list(input),
            markReplayed: (id) => inner.markReplayed(id),
            delete: (id) => inner.delete(id),
        };
    }
}
