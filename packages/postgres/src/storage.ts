import type { EventStorage, WakeNotifier } from "@meridian/events";
import type { Pool } from "pg";
import { PostgresOutboxStore } from "./outbox-store.js";
import { poolExecutor, tableNames, type TableNames, type TableNamingOptions } from "./sql.js";
import {
    PostgresDeadLetterStore,
    PostgresDeferralStore,
    PostgresEntityLockProvider,
    PostgresInboxStore,
    PostgresTombstoneStore,
    PostgresWatermarkStore,
} from "./stores.js";
import {
    pgTransactions,
    type PgTransaction,
    type PostgresTransactionBridge,
} from "./transactions.js";

export interface PostgresStorageOptions extends TableNamingOptions {
    /** Used by non-tx stores (deferrals, dead letters) and by the default raw-pg bridge. */
    readonly pool: Pool;
    /** Edge wakeups, e.g. `new PostgresListenNotifyWakeNotifier({ pool })`. */
    readonly notifier?: WakeNotifier;
    /** Clock (epoch ms) for record timestamps. Default `Date.now`. */
    readonly now?: () => number;
}

export interface PostgresStorage<TTx> extends EventStorage<TTx> {
    readonly transactions: PostgresTransactionBridge<TTx>;
    readonly tables: TableNames;
    /** Opt-in transactional outbox (migration `002_outbox`); e.g. `createOutboxWriter({ store: storage.outbox })`. */
    readonly outbox: PostgresOutboxStore<TTx>;
}

/** Raw `pg` storage: `ctx.tx` is a `PgTransaction`. */
export function createPostgresStorage(
    options: PostgresStorageOptions & { readonly transactions?: undefined },
): PostgresStorage<PgTransaction>;
/** ORM storage: `ctx.tx` is the bridge's transaction handle (Prisma/Drizzle/Kysely/...). */
export function createPostgresStorage<TTx>(
    options: PostgresStorageOptions & { readonly transactions: PostgresTransactionBridge<TTx> },
): PostgresStorage<TTx>;
export function createPostgresStorage<TTx>(
    options: PostgresStorageOptions & { readonly transactions?: PostgresTransactionBridge<TTx> },
): PostgresStorage<TTx> | PostgresStorage<PgTransaction> {
    return options.transactions
        ? buildStorage(options, options.transactions)
        : buildStorage(options, pgTransactions(options.pool));
}

function buildStorage<TTx>(
    options: PostgresStorageOptions,
    bridge: PostgresTransactionBridge<TTx>,
): PostgresStorage<TTx> {
    const names = tableNames(options);
    const now = options.now ?? Date.now;
    const pool = poolExecutor(options.pool);
    const executorFor = (tx: TTx) => bridge.executor(tx);
    const storage: PostgresStorage<TTx> = {
        tables: names,
        transactions: bridge,
        inbox: new PostgresInboxStore(names, executorFor),
        watermarks: new PostgresWatermarkStore(names, executorFor),
        tombstones: new PostgresTombstoneStore(names, executorFor),
        locks: new PostgresEntityLockProvider(executorFor),
        deferrals: new PostgresDeferralStore(names, pool, executorFor, now),
        deadLetters: new PostgresDeadLetterStore(names, pool, now),
        outbox: new PostgresOutboxStore(names, pool, executorFor),
        ...(options.notifier ? { notifier: options.notifier } : {}),
    };
    return Object.freeze(storage);
}
