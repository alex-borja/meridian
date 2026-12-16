import { MeridianError } from "@meridian/core";
import type { Pool } from "pg";
import { tableNames, tsParam, type TableNames, type TableNamingOptions } from "./sql.js";

/** Per-table TTLs in ms. A table whose TTL is omitted is not pruned. */
export interface PruneTtls {
    /** Inbox claims by `processed_at`. Must exceed the longest possible redelivery window. */
    readonly inboxMs?: number;
    /** Dead letters by `replayed_at` (replayed only, unless `includeUnreplayedDeadLetters`). */
    readonly deadLettersMs?: number;
    /** `DEAD` deferrals by `updated_at` (completed deferrals are already deleted). */
    readonly deferralsMs?: number;
    /**
     * Fulfillments by `fulfilled_at`, never while a `PARKED` deferral of the same consumer
     * still waits for the key. Must exceed the lag between a fulfill and a later
     * `deferUntil` on the same key (a pruned key no longer short-circuits a new park).
     */
    readonly fulfillmentsMs?: number;
    /** DELIVERED outbox records by `delivered_at` (DEAD/PENDING are never pruned). Not consumer-scoped. */
    readonly outboxMs?: number;
}

export interface PruneOptions extends TableNamingOptions {
    /** Precomputed names (e.g. `storage.tables`); overrides `schema` / `tablePrefix`. */
    readonly tables?: TableNames;
    /** Restrict pruning to one consumer. Default: all consumers. */
    readonly consumerId?: string;
    readonly olderThan: PruneTtls;
    /** Also prune dead letters never replayed (by `last_seen_at`). Default false. */
    readonly includeUnreplayedDeadLetters?: boolean;
    /**
     * Tombstones are NEVER pruned unless this is given: dropping one lets a late,
     * out-of-order upsert resurrect a deleted entity. Prunes by `updated_at`.
     */
    readonly pruneTombstones?: { readonly olderThanMs: number };
    /** Rows deleted per statement (short locks). Default 1000. */
    readonly batchSize?: number;
    /** Clock (epoch ms). Default `Date.now`. */
    readonly now?: () => number;
}

export interface PruneResult {
    readonly inbox: number;
    readonly deadLetters: number;
    readonly deferrals: number;
    readonly fulfillments: number;
    readonly tombstones: number;
    readonly outbox: number;
}

function checkMs(name: string, value: number | undefined): void {
    if (value !== undefined && !(Number.isFinite(value) && value >= 0)) {
        throw new MeridianError(`${name} must be a finite number >= 0`, {
            code: "CONFIG_INVALID",
        });
    }
}

/**
 * Deletes expired operational rows in short batches (`ctid` + `LIMIT` + `SKIP LOCKED`), one
 * autocommit statement per batch. Watermarks are entity state and are never pruned.
 */
export async function pruneOperationalTables(
    pool: Pool,
    options: PruneOptions,
): Promise<PruneResult> {
    const ttl = options.olderThan;
    checkMs("olderThan.inboxMs", ttl.inboxMs);
    checkMs("olderThan.deadLettersMs", ttl.deadLettersMs);
    checkMs("olderThan.deferralsMs", ttl.deferralsMs);
    checkMs("olderThan.fulfillmentsMs", ttl.fulfillmentsMs);
    checkMs("olderThan.outboxMs", ttl.outboxMs);
    checkMs("pruneTombstones.olderThanMs", options.pruneTombstones?.olderThanMs);
    const batchSize = options.batchSize ?? 1000;
    if (!Number.isInteger(batchSize) || batchSize < 1) {
        throw new MeridianError("batchSize must be a positive integer", { code: "CONFIG_INVALID" });
    }
    const names = options.tables ?? tableNames(options);
    const now = (options.now ?? Date.now)();
    const consumerId = options.consumerId ?? null;

    /** `where` may use `$1` (cutoff ms) and `$2` (consumer id or NULL) on alias `x`. */
    const prune = async (
        table: string,
        ttlMs: number | undefined,
        where: string,
        scoped = true,
    ) => {
        if (ttlMs === undefined) return 0;
        // Unscoped tables still reference $2 so Postgres can type the parameter.
        const scope = scoped
            ? "($2::text IS NULL OR x.consumer_id = $2::text)"
            : "($2::text IS NULL OR $2::text IS NOT NULL)";
        const sql = `DELETE FROM ${table} WHERE ctid = ANY(ARRAY(
            SELECT x.ctid FROM ${table} x
            WHERE ${scope} AND ${where}
            LIMIT $3::integer FOR UPDATE SKIP LOCKED))`;
        let total = 0;
        for (;;) {
            const result = await pool.query(sql, [now - ttlMs, consumerId, batchSize]);
            const deleted = result.rowCount ?? 0;
            total += deleted;
            if (deleted < batchSize) return total;
        }
    };

    const cutoff = tsParam(1);
    const inbox = await prune(names.table("inbox"), ttl.inboxMs, `x.processed_at < ${cutoff}`);
    const deadLetters = await prune(
        names.table("dead_letters"),
        ttl.deadLettersMs,
        options.includeUnreplayedDeadLetters
            ? `COALESCE(x.replayed_at, x.last_seen_at) < ${cutoff}`
            : `x.replayed_at < ${cutoff}`,
    );
    const deferrals = await prune(
        names.table("deferrals"),
        ttl.deferralsMs,
        `x.state = 'DEAD' AND x.updated_at < ${cutoff}`,
    );
    const fulfillments = await prune(
        names.table("fulfillments"),
        ttl.fulfillmentsMs,
        `x.fulfilled_at < ${cutoff} AND NOT EXISTS (
            SELECT 1 FROM ${names.table("deferrals")} d
            WHERE d.consumer_id = x.consumer_id AND d.waiting_for = x.key AND d.state = 'PARKED')`,
    );
    const tombstones = await prune(
        names.table("tombstones"),
        options.pruneTombstones?.olderThanMs,
        `x.updated_at < ${cutoff}`,
    );
    const outbox = await prune(
        names.table("outbox"),
        ttl.outboxMs,
        `x.state = 'DELIVERED' AND x.delivered_at < ${cutoff}`,
        false,
    );
    return Object.freeze({ inbox, deadLetters, deferrals, fulfillments, tombstones, outbox });
}
