import type { CompiledQuery, Kysely, Transaction } from "kysely";
import type { SqlExecutor, SqlResult } from "../sql.js";
import type { PostgresTransactionBridge } from "../transactions.js";

export type KyselyIsolationLevel = "read committed" | "repeatable read" | "serializable";

export interface KyselyTransactionsOptions {
    readonly isolationLevel?: KyselyIsolationLevel;
}

let querySeq = 0;

/**
 * Builds the same object `CompiledQuery.raw(sql, parameters)` returns, structurally, so this
 * subpath never imports `kysely` at runtime (NFR-4).
 */
function rawCompiledQuery<R>(sql: string, parameters: readonly unknown[]): CompiledQuery<R> {
    querySeq = (querySeq + 1) % Number.MAX_SAFE_INTEGER;
    return Object.freeze({
        sql,
        parameters: Object.freeze([...parameters]),
        query: Object.freeze({
            kind: "RawNode" as const,
            sqlFragments: Object.freeze([sql]),
            parameters: Object.freeze([]),
        }),
        queryId: Object.freeze({ queryId: `meridian-${querySeq}` }),
    });
}

/** SQL executor over a Kysely transaction (`$n` placeholders are passed through verbatim). */
export function kyselyExecutor<DB>(trx: Transaction<DB>): SqlExecutor {
    return {
        async query<R>(sql: string, params: readonly unknown[] = []): Promise<SqlResult<R>> {
            const result = await trx.executeQuery(rawCompiledQuery<R>(sql, params));
            const rows: R[] = [...result.rows];
            const affected = result.numAffectedRows;
            return { rows, rowCount: affected === undefined ? rows.length : Number(affected) };
        },
    };
}

/** Kysely bridge: `db.transaction().execute(fn)`; `ctx.tx` is the `Transaction<DB>`. */
export function kyselyTransactions<DB>(
    db: Kysely<DB>,
    options: KyselyTransactionsOptions = {},
): PostgresTransactionBridge<Transaction<DB>> {
    const level = options.isolationLevel;
    return Object.freeze({
        withTransaction: <T>(fn: (tx: Transaction<DB>) => Promise<T>): Promise<T> => {
            const builder = db.transaction();
            return (level ? builder.setIsolationLevel(level) : builder).execute(fn);
        },
        executor: (tx: Transaction<DB>): SqlExecutor => kyselyExecutor(tx),
    });
}
