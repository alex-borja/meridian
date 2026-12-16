import { MeridianError } from "@meridian/core";
import type { WakeListener, WakeNotifier } from "../ports/wake-notifier.js";

/** Process-local notifier; listener errors are isolated (best-effort edge trigger). */
export class InMemoryWakeNotifier implements WakeNotifier {
    readonly #listeners = new Map<string, Set<WakeListener>>();
    #closed = false;

    async notify(channel: string): Promise<void> {
        if (this.#closed) return;
        const listeners = [...(this.#listeners.get(channel) ?? [])];
        await Promise.allSettled(listeners.map(async (listener) => listener(channel)));
    }

    async subscribe(channel: string, listener: WakeListener): Promise<() => Promise<void>> {
        if (this.#closed)
            throw new MeridianError("WakeNotifier is closed", { code: "NOTIFIER_CLOSED" });
        const set = this.#listeners.get(channel) ?? new Set<WakeListener>();
        set.add(listener);
        this.#listeners.set(channel, set);
        return async () => {
            set.delete(listener);
        };
    }

    async close(): Promise<void> {
        this.#closed = true;
        this.#listeners.clear();
    }
}
