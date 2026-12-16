import { MeridianError } from "@meridian/core";
import type { TransactionProvider } from "@meridian/events";
import type { Pool, PoolClient } from "pg";
import type { SqlExecutor, SqlResult } from "./sql.js";

/**
 * The seam ORM bridges implement: run ONE transaction and expose a `SqlExecutor` bound to
 * it, so `ctx.tx` (domain writes) and every tx-scoped Meridian store commit atomically.
 */
export interface PostgresTransactionBridge<TTx> extends TransactionProvider<TTx> {
    executor(tx: TTx): SqlExecutor;
}

export type PgIsolationLevel = "READ COMMITTED" | "REPEATABLE READ" | "SERIALIZABLE";

export interface PgTransactionsOptions {
    /** Default: server default (normally READ COMMITTED). */
    readonly isolationLevel?: PgIsolationLevel;
}

/** Raw `pg` transaction handle passed as `ctx.tx`. Valid only inside `withTransaction`. */
export interface PgTransaction {
    /** The checked-out client running `BEGIN ... COMMIT`; use it for domain writes. */
    readonly client: PoolClient;
    /** Same connection as `client`, guarded against use after the tx ended. */
    readonly executor: SqlExecutor;
}

const ISOLATION_LEVELS: readonly PgIsolationLevel[] = [
    "READ COMMITTED",
    "REPEATABLE READ",
    "SERIALIZABLE",
];

class PgTransactionBridge implements PostgresTransactionBridge<PgTransaction> {
    readonly #pool: Pool;
    readonly #begin: string;

    constructor(pool: Pool, options: PgTransactionsOptions) {
        this.#pool = pool;
        const level = options.isolationLevel;
        if (level !== undefined && !ISOLATION_LEVELS.includes(level)) {
            throw new MeridianError(`Invalid isolationLevel ${JSON.stringify(level)}`, {
                code: "CONFIG_INVALID",
            });
        }
        this.#begin = level === undefined ? "BEGIN" : `BEGIN ISOLATION LEVEL ${level}`;
    }

    async withTransaction<T>(fn: (tx: PgTransaction) => Promise<T>): Promise<T> {
        const client = await this.#pool.connect();
        let open = true;
        const executor: SqlExecutor = {
            async query<R>(sql: string, params: readonly unknown[] = []): Promise<SqlResult<R>> {
                if (!open)
                    throw new MeridianError("PgTransaction used after it ended", {
                        code: "TX_CLOSED",
                    });
                const result = await client.query(sql, [...params]);
                const rows: R[] = result.rows;
                return { rows, rowCount: result.rowCount ?? 0 };
            },
        };
        // Destroy (not recycle) the client unless the tx ended cleanly via COMMIT or ROLLBACK.
        let clean = false;
        try {
            await client.query(this.#begin);
            let value: T;
            try {
                value = await fn(Object.freeze({ client, executor }));
            } catch (error) {
                open = false;
                await client.query("ROLLBACK").then(
                    () => void (clean = true),
                    () => undefined,
                );
                throw error;
            }
            open = false;
            await client.query("COMMIT");
            clean = true;
            return value;
        } finally {
            open = false;
            client.release(!clean);
        }
    }

    executor(tx: PgTransaction): SqlExecutor {
        return tx.executor;
    }
}

/** Raw `pg` bridge: BEGIN/COMMIT/ROLLBACK on a pooled client, released on every path. */
export function pgTransactions(
    pool: Pool,
    options: PgTransactionsOptions = {},
): PostgresTransactionBridge<PgTransaction> {
    return new PgTransactionBridge(pool, options);
}
