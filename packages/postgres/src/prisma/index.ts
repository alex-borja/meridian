import type { SqlExecutor, SqlResult } from "../sql.js";
import type { PostgresTransactionBridge } from "../transactions.js";

/**
 * The part of a Prisma interactive-transaction client Meridian uses. Any generated Prisma
 * client (`prisma-client-js` or `prisma-client`, Prisma 5+) satisfies it structurally, so this
 * subpath never imports `@prisma/client` at runtime.
 */
export interface PrismaTransactionClient {
    $queryRawUnsafe<T = unknown>(query: string, ...values: unknown[]): PromiseLike<T>;
    $executeRawUnsafe(query: string, ...values: unknown[]): PromiseLike<number>;
}

export type PrismaIsolationLevel = "ReadCommitted" | "RepeatableRead" | "Serializable";

export interface PrismaTransactionsOptions {
    readonly isolationLevel?: PrismaIsolationLevel;
    /** Max ms to wait for a connection (Prisma default 2000). */
    readonly maxWait?: number;
    /** Max ms the interactive transaction may run (Prisma default 5000). */
    readonly timeout?: number;
}

/** A Prisma client exposing the interactive (callback) form of `$transaction`. */
export interface PrismaClientLike<TTx extends PrismaTransactionClient> {
    $transaction<R>(
        fn: (tx: TTx) => Promise<R>,
        options?: { isolationLevel?: PrismaIsolationLevel; maxWait?: number; timeout?: number },
    ): PromiseLike<R>;
}

const RETURNS_ROWS = /^\s*(?:SELECT|WITH|VALUES|TABLE)\b|\bRETURNING\b/i;

/**
 * SQL executor over a Prisma transaction client. Statements that produce rows (SELECT/WITH or
 * `RETURNING`) go through `$queryRawUnsafe` (`rowCount` = rows returned); every other
 * statement goes through `$executeRawUnsafe`, whose affected-row count is the `rowCount`
 * Meridian's fenced INSERT/UPDATE/DELETE statements rely on.
 */
export function prismaExecutor(tx: PrismaTransactionClient): SqlExecutor {
    return {
        async query<R>(sql: string, params: readonly unknown[] = []): Promise<SqlResult<R>> {
            if (RETURNS_ROWS.test(sql)) {
                const rows = await tx.$queryRawUnsafe<R[]>(sql, ...params);
                return { rows, rowCount: rows.length };
            }
            const rowCount = await tx.$executeRawUnsafe(sql, ...params);
            return { rows: [], rowCount };
        },
    };
}

/**
 * Prisma bridge: one `prisma.$transaction(async (tx) => ...)` runs the handler's domain writes
 * (`ctx.tx.<model>.create(...)`) and Meridian's tx-scoped statements atomically.
 */
export function prismaTransactions<TTx extends PrismaTransactionClient>(
    prisma: PrismaClientLike<TTx>,
    options: PrismaTransactionsOptions = {},
): PostgresTransactionBridge<TTx> {
    const txOptions = {
        ...(options.isolationLevel ? { isolationLevel: options.isolationLevel } : {}),
        ...(options.maxWait !== undefined ? { maxWait: options.maxWait } : {}),
        ...(options.timeout !== undefined ? { timeout: options.timeout } : {}),
    };
    return Object.freeze({
        withTransaction: <T>(fn: (tx: TTx) => Promise<T>): Promise<T> =>
            Promise.resolve(prisma.$transaction((tx) => fn(tx), txOptions)),
        executor: (tx: TTx): SqlExecutor => prismaExecutor(tx),
    });
}
