import type { DeadLetterStore } from "./dead-letters.js";
import type { DeferralStore } from "./deferrals.js";
import type { InboxStore } from "./inbox.js";
import type { EntityLockProvider } from "./locks.js";
import type { TombstoneStore, WatermarkStore } from "./positions.js";
import type { TransactionProvider } from "./transaction.js";
import type { WakeNotifier } from "./wake-notifier.js";

/** Convergence state a `ConsistencyStrategy` reads/writes inside the domain tx. */
export interface ConsistencyStores<TTx> {
    readonly watermarks: WatermarkStore<TTx>;
    readonly tombstones: TombstoneStore<TTx>;
}

/** Composition of every port for standard users; each port is usable alone (ISP). */
export interface EventStorage<TTx> extends ConsistencyStores<TTx> {
    readonly transactions: TransactionProvider<TTx>;
    readonly inbox: InboxStore<TTx>;
    readonly locks: EntityLockProvider<TTx>;
    readonly deferrals: DeferralStore<TTx>;
    readonly deadLetters: DeadLetterStore;
    /** Optional edge wakeups; without it the drainer relies on level sweeps. */
    readonly notifier?: WakeNotifier;
}
