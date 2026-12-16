interface Entry {
    holder: number;
    readonly waiters: Array<{ readonly owner: number; readonly resolve: () => void }>;
}

/** FIFO async mutex per key; re-entrant for the same owner. */
export class KeyedMutex {
    readonly #entries = new Map<string, Entry>();

    acquire(key: string, owner: number): Promise<void> {
        const entry = this.#entries.get(key);
        if (!entry) {
            this.#entries.set(key, { holder: owner, waiters: [] });
            return Promise.resolve();
        }
        if (entry.holder === owner) return Promise.resolve();
        return new Promise((resolve) => entry.waiters.push({ owner, resolve }));
    }

    release(key: string, owner: number): void {
        const entry = this.#entries.get(key);
        if (!entry || entry.holder !== owner) return;
        const next = entry.waiters.shift();
        if (!next) {
            this.#entries.delete(key);
            return;
        }
        entry.holder = next.owner;
        next.resolve();
    }

    isLocked(key: string): boolean {
        return this.#entries.has(key);
    }
}
