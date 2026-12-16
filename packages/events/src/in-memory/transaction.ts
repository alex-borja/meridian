import { MeridianError } from "@meridian/core";
import type { TransactionProvider } from "../ports/transaction.js";
import type { KeyedMutex } from "./keyed-mutex.js";

export type InMemoryTxStatus = "open" | "committed" | "rolled_back";

/**
 * In-memory transaction handle. Writes are buffered and applied atomically on commit,
 * discarded on rollback; locks are held until the tx ends. Reads see own writes over
 * the latest committed state (READ COMMITTED, like Postgres' default).
 */
export class InMemoryTx {
    readonly id: number;
    #status: InMemoryTxStatus = "open";
    readonly #effects: Array<() => void> = [];
    readonly #held = new Set<string>();
    readonly #mutex: KeyedMutex;

    constructor(id: number, mutex: KeyedMutex) {
        this.id = id;
        this.#mutex = mutex;
    }

    get status(): InMemoryTxStatus {
        return this.#status;
    }

    assertOpen(): void {
        if (this.#status !== "open") {
            throw new MeridianError(`In-memory tx ${this.id} is ${this.#status}`, {
                code: "TX_CLOSED",
            });
        }
    }

    /** Buffers a side effect applied (in order) only if the tx commits. Use it for domain writes in tests. */
    onCommit(effect: () => void): void {
        this.assertOpen();
        this.#effects.push(effect);
    }

    /** Acquires `key` until the tx ends (re-entrant). */
    async lock(key: string): Promise<void> {
        this.assertOpen();
        if (this.#held.has(key)) return;
        await this.#mutex.acquire(key, this.id);
        if (this.#status !== "open") {
            this.#mutex.release(key, this.id);
            this.assertOpen();
        }
        this.#held.add(key);
    }

    /** @internal Called by the provider exactly once. */
    finish(commit: boolean): void {
        if (this.#status !== "open") return;
        try {
            if (commit) for (const effect of this.#effects) effect();
        } finally {
            this.#status = commit ? "committed" : "rolled_back";
            for (const key of this.#held) this.#mutex.release(key, this.id);
            this.#held.clear();
        }
    }
}

export class InMemoryTransactionProvider implements TransactionProvider<InMemoryTx> {
    #sequence = 0;
    readonly #mutex: KeyedMutex;

    constructor(mutex: KeyedMutex) {
        this.#mutex = mutex;
    }

    async withTransaction<T>(fn: (tx: InMemoryTx) => Promise<T>): Promise<T> {
        const tx = new InMemoryTx(++this.#sequence, this.#mutex);
        let result: T;
        try {
            result = await fn(tx);
        } catch (error) {
            tx.finish(false);
            throw error;
        }
        tx.finish(true);
        return result;
    }
}
