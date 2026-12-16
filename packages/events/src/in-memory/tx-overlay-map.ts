import type { InMemoryTx } from "./transaction.js";

/** Committed map + per-tx write overlay merged into it on commit. */
export class TxOverlayMap<V> {
    readonly committed = new Map<string, V>();
    readonly #overlays = new WeakMap<InMemoryTx, Map<string, V>>();

    get(tx: InMemoryTx, key: string): V | undefined {
        tx.assertOpen();
        const overlay = this.#overlays.get(tx);
        return overlay?.has(key) ? overlay.get(key) : this.committed.get(key);
    }

    set(tx: InMemoryTx, key: string, value: V): void {
        tx.assertOpen();
        let overlay = this.#overlays.get(tx);
        if (!overlay) {
            const created = new Map<string, V>();
            overlay = created;
            this.#overlays.set(tx, created);
            tx.onCommit(() => {
                for (const [k, v] of created) this.committed.set(k, v);
            });
        }
        overlay.set(key, value);
    }
}

/** Unambiguous composite key. */
export function compositeKey(...parts: readonly string[]): string {
    return JSON.stringify(parts);
}
