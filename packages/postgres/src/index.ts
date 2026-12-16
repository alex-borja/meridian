export const VERSION = "0.3.0";

export {
    isUuid,
    poolExecutor,
    tableNames,
    TABLES,
    type SqlExecutor,
    type SqlResult,
    type TableName,
    type TableNames,
    type TableNamingOptions,
} from "./sql.js";
export {
    pgTransactions,
    type PgIsolationLevel,
    type PgTransaction,
    type PgTransactionsOptions,
    type PostgresTransactionBridge,
} from "./transactions.js";
export {
    ensureSchema,
    exportMigrations,
    type EnsureSchemaResult,
    type Migration,
} from "./migrations.js";
export {
    PostgresDeadLetterStore,
    PostgresDeferralStore,
    PostgresEntityLockProvider,
    PostgresInboxStore,
    PostgresTombstoneStore,
    PostgresWatermarkStore,
    type ExecutorFor,
} from "./stores.js";
export { PostgresOutboxStore, type PostgresOutboxStoreOptions } from "./outbox-store.js";
export {
    hashChannelName,
    PostgresListenNotifyWakeNotifier,
    type ListenConnection,
    type PostgresListenNotifyOptions,
    type ReconnectOptions,
} from "./notifier.js";
export {
    pruneOperationalTables,
    type PruneOptions,
    type PruneResult,
    type PruneTtls,
} from "./prune.js";
export {
    createPostgresStorage,
    type PostgresStorage,
    type PostgresStorageOptions,
} from "./storage.js";
