import { MeridianError } from "@meridian/core";
import type { Pool } from "pg";

/** Result shape every Meridian SQL statement needs (driver-neutral). */
export interface SqlResult<R> {
    readonly rows: R[];
    readonly rowCount: number;
}

/**
 * Minimal positional-parameter (`$1..$n`) SQL seam. ORM bridges (Prisma/Drizzle/Kysely)
 * implement this over THEIR transaction handle so Meridian tables share the user's tx.
 */
export interface SqlExecutor {
    query<R>(sql: string, params?: readonly unknown[]): Promise<SqlResult<R>>;
}

/** Autocommit executor over a `pg` pool (used by non-tx stores: deferrals, dead letters). */
export function poolExecutor(pool: Pool): SqlExecutor {
    return {
        async query<R>(sql: string, params: readonly unknown[] = []): Promise<SqlResult<R>> {
            const result = await pool.query(sql, [...params]);
            const rows: R[] = result.rows;
            return { rows, rowCount: result.rowCount ?? 0 };
        },
    };
}

export interface TableNamingOptions {
    /** Target schema. Default `"public"`. */
    readonly schema?: string;
    /** Table name prefix. Default `"meridian_"`. */
    readonly tablePrefix?: string;
}

const SCHEMA_RE = /^[a-z_][a-z0-9_]{0,62}$/;
const PREFIX_RE = /^[a-z_][a-z0-9_]{0,39}$/;

export const TABLES = [
    "inbox",
    "watermarks",
    "tombstones",
    "deferrals",
    "fulfillments",
    "dead_letters",
    "outbox",
    "schema_migrations",
] as const;
export type TableName = (typeof TABLES)[number];

/** Validated, quoted identifiers for every Meridian table. */
export interface TableNames {
    readonly schema: string;
    readonly prefix: string;
    /** Quoted, schema-qualified table reference, e.g. `"public"."meridian_inbox"`. */
    table(name: TableName): string;
    /** Quoted bare identifier `"<prefix><suffix>"` (index / constraint names). */
    ident(suffix: string): string;
}

export function tableNames(options: TableNamingOptions = {}): TableNames {
    const schema = options.schema ?? "public";
    const prefix = options.tablePrefix ?? "meridian_";
    if (!SCHEMA_RE.test(schema)) {
        throw new MeridianError(
            `Invalid schema name ${JSON.stringify(schema)} (expected ${SCHEMA_RE.source})`,
            { code: "CONFIG_INVALID" },
        );
    }
    if (!PREFIX_RE.test(prefix)) {
        throw new MeridianError(
            `Invalid tablePrefix ${JSON.stringify(prefix)} (expected ${PREFIX_RE.source})`,
            { code: "CONFIG_INVALID" },
        );
    }
    return Object.freeze({
        schema,
        prefix,
        table: (name: TableName) => `"${schema}"."${prefix}${name}"`,
        ident: (suffix: string) => `"${prefix}${suffix}"`,
    });
}

/** SQL expression converting an epoch-ms parameter to `timestamptz` (exact to the ms). */
export function tsParam(index: number): string {
    return `(timestamptz 'epoch' + ($${index}::float8) * interval '1 millisecond')`;
}

/** SQL expression reading a `timestamptz` column as epoch ms (float8 → JS number). */
export function msColumn(column: string): string {
    return `(extract(epoch from ${column}) * 1000)::float8`;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Ids are opaque strings; non-UUID input simply matches nothing (never `Number()`). */
export function isUuid(value: string): boolean {
    return UUID_RE.test(value);
}
