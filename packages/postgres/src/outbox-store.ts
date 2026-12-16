import { randomUUID } from "node:crypto";
import type { EventEnvelope } from "@meridian/events";
import {
    outboxChannel,
    type ClaimOutboxInput,
    type OutboxEntry,
    type OutboxRecord,
    type OutboxSettlement,
    type OutboxStore,
} from "@meridian/events/outbox";
import { hashChannelName } from "./notifier.js";
import { msColumn, tsParam, type SqlExecutor, type TableNames } from "./sql.js";
import { envelopeJson, readEnvelope, type ExecutorFor } from "./stores.js";

type OutboxRow = {
    id: string;
    stream: string;
    envelope: EventEnvelope;
    partition_key: string | null;
    attempts: number;
    created_at_ms: number;
    available_at_ms: number;
    lease_token: string;
    last_error: string | null;
};

export interface PostgresOutboxStoreOptions {
    /** Emit `pg_notify` (delivered on commit) on every append. Default true. */
    readonly notify?: boolean;
}

/**
 * Postgres `OutboxStore` (migration `002_outbox`). `append` is ONE `INSERT ... SELECT FROM
 * unnest(...)` plus an in-tx `pg_notify` (Postgres delivers it only on commit); `claim` is ONE
 * `FOR UPDATE SKIP LOCKED` CTE; `settle` is ONE lease-fenced `UPDATE ... FROM unnest(...)`
 * that locks rows in id order (no deadlock between overlapping settlements).
 */
export class PostgresOutboxStore<TTx> implements OutboxStore<TTx> {
    readonly #t: string;
    readonly #notify: boolean;

    constructor(
        names: TableNames,
        private readonly pool: SqlExecutor,
        private readonly executorFor: ExecutorFor<TTx>,
        options: PostgresOutboxStoreOptions = {},
    ) {
        this.#t = names.table("outbox");
        this.#notify = options.notify ?? true;
    }

    async append(
        tx: TTx,
        stream: string,
        entries: readonly OutboxEntry[],
        now: number,
    ): Promise<number> {
        if (entries.length === 0) return 0;
        const { rows } = await this.executorFor(tx).query<{ n: number }>(
            `WITH ins AS (
                INSERT INTO ${this.#t} (id, stream, message_id, type, envelope, partition_key, state, attempts, available_at, created_at, updated_at)
                SELECT u.id, $1, u.message_id, u.type, u.envelope::jsonb, u.partition_key, 'PENDING', 0, ${tsParam(7)}, ${tsParam(7)}, ${tsParam(7)}
                FROM unnest($2::uuid[], $3::text[], $4::text[], $5::text[], $6::text[]) WITH ORDINALITY
                    AS u(id, message_id, type, envelope, partition_key, ord)
                ORDER BY u.ord
                ON CONFLICT (stream, message_id) DO NOTHING
                RETURNING 1
            ), wake AS (
                SELECT pg_notify($8, '') WHERE $9::boolean
            )
            SELECT (SELECT count(*) FROM ins)::int AS n, (SELECT count(*) FROM wake)::int AS w`,
            [
                stream,
                entries.map((e) => e.id),
                entries.map((e) => e.envelope.messageId),
                entries.map((e) => e.envelope.type),
                entries.map((e) => envelopeJson(e.envelope)),
                entries.map((e) => e.key ?? null),
                now,
                hashChannelName(outboxChannel(stream)),
                this.#notify,
            ],
        );
        return Number(rows[0]?.n ?? 0);
    }

    async claim(input: ClaimOutboxInput): Promise<readonly OutboxRecord[]> {
        const { stream, limit, leaseMs, now } = input;
        const { rows } = await this.pool.query<OutboxRow>(
            `WITH cand AS (
                SELECT o.id FROM ${this.#t} o
                WHERE o.stream = $1 AND (
                    (o.state = 'PENDING' AND o.available_at <= ${tsParam(2)})
                    OR (o.state = 'CLAIMED' AND o.lease_expires_at <= ${tsParam(2)}))
                ORDER BY o.available_at, o.seq
                LIMIT $3
                FOR UPDATE SKIP LOCKED
            ), claimed AS (
                UPDATE ${this.#t} o SET
                    state = 'CLAIMED',
                    lease_token = $5,
                    lease_expires_at = ${tsParam(2)} + ($4::float8) * interval '1 millisecond',
                    attempts = o.attempts + 1,
                    updated_at = ${tsParam(2)}
                FROM cand WHERE o.id = cand.id
                RETURNING o.id::text AS id, o.stream, o.envelope, o.partition_key, o.attempts, o.seq,
                    ${msColumn("o.created_at")} AS created_at_ms, ${msColumn("o.available_at")} AS available_at_ms,
                    o.lease_token, o.last_error
            )
            SELECT * FROM claimed ORDER BY available_at_ms, seq`,
            [stream, now, Math.max(0, Math.trunc(limit)), leaseMs, randomUUID()],
        );
        return rows.map((r) =>
            Object.freeze({
                id: r.id,
                stream: r.stream,
                envelope: readEnvelope(r.envelope),
                attempts: Number(r.attempts),
                createdAt: Number(r.created_at_ms),
                availableAt: Number(r.available_at_ms),
                leaseToken: r.lease_token,
                ...(r.partition_key === null ? {} : { key: r.partition_key }),
                ...(r.last_error === null ? {} : { lastError: r.last_error }),
            }),
        );
    }

    async settle(settlements: readonly OutboxSettlement[], now: number): Promise<number> {
        if (settlements.length === 0) return 0;
        const result = await this.pool.query(
            `WITH u AS (
                SELECT * FROM unnest($1::uuid[], $2::text[], $3::text[], $4::float8[], $5::text[])
                    AS u(id, lease_token, outcome, available_ms, error)
            ), locked AS (
                SELECT o.id FROM ${this.#t} o JOIN u ON u.id = o.id
                WHERE o.state = 'CLAIMED' AND o.lease_token = u.lease_token
                ORDER BY o.id
                FOR UPDATE OF o
            )
            UPDATE ${this.#t} o SET
                state = CASE u.outcome WHEN 'delivered' THEN 'DELIVERED' WHEN 'dead' THEN 'DEAD' ELSE 'PENDING' END,
                delivered_at = CASE WHEN u.outcome = 'delivered' THEN ${tsParam(6)} ELSE NULL END,
                available_at = CASE WHEN u.outcome = 'retry'
                    THEN timestamptz 'epoch' + u.available_ms * interval '1 millisecond' ELSE o.available_at END,
                last_error = COALESCE(u.error, o.last_error),
                lease_token = NULL, lease_expires_at = NULL, updated_at = ${tsParam(6)}
            FROM u, locked
            WHERE o.id = locked.id AND u.id = o.id AND o.state = 'CLAIMED' AND o.lease_token = u.lease_token`,
            [
                settlements.map((s) => s.id),
                settlements.map((s) => s.leaseToken),
                settlements.map((s) => s.outcome),
                settlements.map((s) => (s.outcome === "retry" ? s.availableAt : null)),
                settlements.map((s) => (s.outcome === "delivered" ? null : (s.error ?? null))),
                now,
            ],
        );
        return result.rowCount;
    }
}
