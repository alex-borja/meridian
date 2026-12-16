import type { SQL, sql as drizzleSql } from "drizzle-orm";
import type { SqlExecutor, SqlResult } from "../sql.js";
import type { PostgresTransactionBridge } from "../transactions.js";

/** Drizzle's `sql` tag. The caller passes it in, so the runtime import stays in user code. */
export type DrizzleSqlTag = typeof drizzleSql;

/** The part of a Drizzle Postgres transaction Meridian uses (node-postgres / postgres-js). */
export interface DrizzleTransactionLike {
    execute(query: SQL): PromiseLike<unknown>;
}

export interface DrizzleDatabaseLike<TTx extends DrizzleTransactionLike, TConfig> {
    transaction<R>(fn: (tx: TTx) => Promise<R>, config?: TConfig): Promise<R>;
}

export interface DrizzleTransactionsOptions<TConfig> {
    /** The `sql` tag from `drizzle-orm`, used to build parameterized statements. */
    readonly sql: DrizzleSqlTag;
    /** Forwarded to `db.transaction(fn, config)`, e.g. `{ isolationLevel: "serializable" }`. */
    readonly config?: TConfig;
}

const PLACEHOLDER = /\$(\d+)/g;

/**
 * Re-expresses a `$n` statement as a Drizzle `sql` template: the text between placeholders
 * becomes the template strings and each `$n` its bound value (repeats bind the value again),
 * so Drizzle renumbers parameters itself. Casts such as `$1::uuid` stay in the text.
 */
export function toDrizzleSql(tag: DrizzleSqlTag, sql: string, params: readonly unknown[]): SQL {
    const strings: string[] = [];
    const values: unknown[] = [];
    let last = 0;
    for (const match of sql.matchAll(PLACEHOLDER)) {
        const index = Number(match[1]) - 1;
        if (index < 0 || index >= params.length) {
            throw new RangeError(`SQL placeholder $${index + 1} has no parameter`);
        }
        strings.push(sql.slice(last, match.index));
        // `sql.param` binds arrays as ONE parameter (a bare array would expand to a list).
        values.push(tag.param(params[index]));
        last = match.index + match[0].length;
    }
    strings.push(sql.slice(last));
    const template: TemplateStringsArray = Object.assign([...strings], { raw: [...strings] });
    return tag(template, ...values);
}

interface DriverResult {
    readonly rows?: unknown;
    readonly rowCount?: unknown;
    readonly count?: unknown;
}

function isRecord(value: unknown): value is DriverResult {
    return typeof value === "object" && value !== null;
}

/**
 * Normalizes the driver result: node-postgres returns `{ rows, rowCount }`; postgres-js
 * returns an array of rows carrying `count` (affected rows).
 */
function readResult<R>(raw: unknown): SqlResult<R> {
    if (Array.isArray(raw)) {
        const rows: R[] = [...raw];
        const count = isRecord(raw) && typeof raw.count === "number" ? raw.count : rows.length;
        return { rows, rowCount: count };
    }
    if (isRecord(raw) && Array.isArray(raw.rows)) {
        const rows: R[] = [...raw.rows];
        return {
            rows,
            rowCount: typeof raw.rowCount === "number" ? raw.rowCount : rows.length,
        };
    }
    return { rows: [], rowCount: 0 };
}

export function drizzleExecutor(tx: DrizzleTransactionLike, tag: DrizzleSqlTag): SqlExecutor {
    return {
        async query<R>(sql: string, params: readonly unknown[] = []): Promise<SqlResult<R>> {
            return readResult<R>(await tx.execute(toDrizzleSql(tag, sql, params)));
        },
    };
}

/**
 * Drizzle bridge (`drizzle-orm/node-postgres` or `drizzle-orm/postgres-js`):
 * `drizzleTransactions(db, { sql })`; `ctx.tx` is Drizzle's transaction object.
 */
export function drizzleTransactions<TTx extends DrizzleTransactionLike, TConfig = undefined>(
    db: DrizzleDatabaseLike<TTx, TConfig>,
    options: DrizzleTransactionsOptions<TConfig>,
): PostgresTransactionBridge<TTx> {
    const { sql: tag, config } = options;
    return Object.freeze({
        withTransaction: <T>(fn: (tx: TTx) => Promise<T>): Promise<T> =>
            config === undefined ? db.transaction(fn) : db.transaction(fn, config),
        executor: (tx: TTx): SqlExecutor => drizzleExecutor(tx, tag),
    });
}
