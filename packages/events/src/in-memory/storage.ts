import type { DeadLetterRecord } from "../ports/dead-letters.js";
import type { DeferralRecord } from "../ports/deferrals.js";
import type { EventStorage } from "../ports/storage.js";
import {
    InMemoryEntityLockProvider,
    InMemoryInboxStore,
    InMemoryTombstoneStore,
    InMemoryWatermarkStore,
    type InboxRow,
    type TombstoneRow,
    type WatermarkRow,
} from "./convergence-stores.js";
import { InMemoryDeadLetterStore } from "./dead-letter-store.js";
import { InMemoryDeferralStore, type FulfillmentRow } from "./deferral-store.js";
import { KeyedMutex } from "./keyed-mutex.js";
import { InMemoryTransactionProvider, type InMemoryTx } from "./transaction.js";
import { InMemoryWakeNotifier } from "./wake-notifier.js";

export interface InMemoryStorageOptions {
    /** Clock (epoch ms) for record timestamps. Default `Date.now`. */
    readonly now?: () => number;
}

/** Committed state only (uncommitted tx writes are invisible, as in Postgres). */
export interface InMemoryStorageSnapshot {
    readonly inbox: readonly InboxRow[];
    readonly watermarks: readonly WatermarkRow[];
    readonly tombstones: readonly TombstoneRow[];
    readonly fulfillments: readonly FulfillmentRow[];
    readonly deferrals: readonly DeferralRecord[];
    readonly deadLetters: readonly DeadLetterRecord[];
}

export interface InMemoryStorage extends EventStorage<InMemoryTx> {
    readonly transactions: InMemoryTransactionProvider;
    readonly inbox: InMemoryInboxStore;
    readonly watermarks: InMemoryWatermarkStore;
    readonly tombstones: InMemoryTombstoneStore;
    readonly locks: InMemoryEntityLockProvider;
    readonly deferrals: InMemoryDeferralStore;
    readonly deadLetters: InMemoryDeadLetterStore;
    readonly notifier: InMemoryWakeNotifier;
    dump(): InMemoryStorageSnapshot;
}

export function createInMemoryStorage(options: InMemoryStorageOptions = {}): InMemoryStorage {
    const now = options.now ?? Date.now;
    const inbox = new InMemoryInboxStore();
    const watermarks = new InMemoryWatermarkStore();
    const tombstones = new InMemoryTombstoneStore();
    const deferrals = new InMemoryDeferralStore(now);
    const deadLetters = new InMemoryDeadLetterStore(now);
    return {
        transactions: new InMemoryTransactionProvider(new KeyedMutex()),
        inbox,
        watermarks,
        tombstones,
        locks: new InMemoryEntityLockProvider(),
        deferrals,
        deadLetters,
        notifier: new InMemoryWakeNotifier(),
        dump: () => ({
            inbox: [...inbox.rows.committed.values()],
            watermarks: [...watermarks.rows.committed.values()],
            tombstones: [...tombstones.rows.committed.values()],
            fulfillments: [...deferrals.fulfillments.committed.values()],
            deferrals: deferrals.all(),
            deadLetters: deadLetters.all(),
        }),
    };
}
