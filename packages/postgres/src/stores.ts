import { Buffer } from "node:buffer";
import { randomUUID } from "node:crypto";
import {
    sortUniqueKeys,
    type ClaimDeferralsInput,
    type DeadLetterPage,
    type DeadLetterRecord,
    type DeadLetterStore,
    type DeferralRecord,
    type DeferralState,
    type DeferralStore,
    type EntityLockProvider,
    type EntityPosition,
    type EventEnvelope,
    type InboxStore,
    type ListDeadLettersInput,
    type RescheduleDeferralInput,
    type ScheduleDeferralInput,
    type ScheduleDeferralResult,
    type TombstoneStore,
    type UpsertDeadLetterInput,
    type WatermarkRef,
    type WatermarkStore,
} from "@meridian/events";
import { isUuid, msColumn, tsParam, type SqlExecutor, type TableNames } from "./sql.js";

/** Resolves the executor bound to the caller's transaction. */
export type ExecutorFor<TTx> = (tx: TTx) => SqlExecutor;

// ---------------------------------------------------------------------------------------------
// Envelope / position (de)serialization — mirrors the in-memory JSON round-trip (jsonb).

/** @internal JSON for a jsonb envelope column (Dates become ISO strings). */
export function envelopeJson(envelope: EventEnvelope): string {
    const out: Record<string, unknown> = {
        messageId: envelope.messageId,
        type: envelope.type,
        payload: envelope.payload,
    };
    if (envelope.occurredAt !== undefined) {
        out["occurredAt"] =
            envelope.occurredAt instanceof Date
                ? envelope.occurredAt.toISOString()
                : envelope.occurredAt;
    }
    if (envelope.schemaVersion !== undefined) out["schemaVersion"] = envelope.schemaVersion;
    if (envelope.headers !== undefined) out["headers"] = envelope.headers;
    const json = JSON.stringify(out);
    // jsonb rejects U+0000 in strings ("unsupported Unicode escape sequence"); such envelopes are
    // stored as a base64 wrapper so they round-trip exactly like InMemoryStorage (TCK parity).
    return json.includes("\\u0000")
        ? JSON.stringify({ [NUL_SAFE_KEY]: Buffer.from(json, "utf8").toString("base64") })
        : json;
}

const NUL_SAFE_KEY = "$meridian:b64json";

/** @internal */
export function readEnvelope(stored: EventEnvelope): EventEnvelope {
    const wrapped: unknown = (stored as unknown as Record<string, unknown>)[NUL_SAFE_KEY];
    const value: EventEnvelope =
        typeof wrapped === "string"
            ? (JSON.parse(Buffer.from(wrapped, "base64").toString("utf8")) as EventEnvelope)
            : stored;
    if (value.headers !== undefined) Object.freeze(value.headers);
    return Object.freeze(value);
}

type PositionRow = { version: number | null; occurred_at_ms: number | null; message_id: string };

function readPosition(row: PositionRow): EntityPosition {
    const out: { version?: number; occurredAtMs?: number; messageId: string } = {
        messageId: row.message_id,
    };
    if (row.version !== null) out.version = row.version;
    if (row.occurred_at_ms !== null) out.occurredAtMs = row.occurred_at_ms;
    return Object.freeze(out);
}

const POSITION_COLUMNS =
    "version::float8 AS version, occurred_at_ms::float8 AS occurred_at_ms, message_id";

// ---------------------------------------------------------------------------------------------
// Inbox / watermarks / tombstones / locks (domain-tx scoped).

export class PostgresInboxStore<TTx> implements InboxStore<TTx> {
    constructor(
        private readonly names: TableNames,
        private readonly executorFor: ExecutorFor<TTx>,
    ) {}

    async claim(tx: TTx, consumerId: string, messageId: string): Promise<boolean> {
        const result = await this.executorFor(tx).query(
            `INSERT INTO ${this.names.table("inbox")} (consumer_id, message_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
            [consumerId, messageId],
        );
        return result.rowCount === 1;
    }
}

export class PostgresWatermarkStore<TTx> implements WatermarkStore<TTx> {
    constructor(
        private readonly names: TableNames,
        private readonly executorFor: ExecutorFor<TTx>,
    ) {}

    async get(tx: TTx, ref: WatermarkRef): Promise<EntityPosition | undefined> {
        const { rows } = await this.executorFor(tx).query<PositionRow>(
            `SELECT ${POSITION_COLUMNS} FROM ${this.names.table("watermarks")} WHERE consumer_id = $1 AND entity_key = $2 AND aspect = $3`,
            [ref.consumerId, ref.entityKey, ref.aspect],
        );
        const row = rows[0];
        return row && readPosition(row);
    }

    async put(tx: TTx, ref: WatermarkRef, position: EntityPosition): Promise<void> {
        await this.executorFor(tx).query(
            `INSERT INTO ${this.names.table("watermarks")} AS w (consumer_id, entity_key, aspect, version, occurred_at_ms, message_id, updated_at)
             VALUES ($1, $2, $3, $4, $5, $6, now())
             ON CONFLICT (consumer_id, entity_key, aspect) DO UPDATE SET
                version = EXCLUDED.version, occurred_at_ms = EXCLUDED.occurred_at_ms,
                message_id = EXCLUDED.message_id, updated_at = EXCLUDED.updated_at`,
            [
                ref.consumerId,
                ref.entityKey,
                ref.aspect,
                position.version ?? null,
                position.occurredAtMs ?? null,
                position.messageId,
            ],
        );
    }
}

export class PostgresTombstoneStore<TTx> implements TombstoneStore<TTx> {
    constructor(
        private readonly names: TableNames,
        private readonly executorFor: ExecutorFor<TTx>,
    ) {}

    async get(tx: TTx, consumerId: string, entityKey: string): Promise<EntityPosition | undefined> {
        const { rows } = await this.executorFor(tx).query<PositionRow>(
            `SELECT ${POSITION_COLUMNS} FROM ${this.names.table("tombstones")} WHERE consumer_id = $1 AND entity_key = $2`,
            [consumerId, entityKey],
        );
        const row = rows[0];
        return row && readPosition(row);
    }

    async put(
        tx: TTx,
        consumerId: string,
        entityKey: string,
        position: EntityPosition,
    ): Promise<void> {
        await this.executorFor(tx).query(
            `INSERT INTO ${this.names.table("tombstones")} AS t (consumer_id, entity_key, version, occurred_at_ms, message_id, updated_at)
             VALUES ($1, $2, $3, $4, $5, now())
             ON CONFLICT (consumer_id, entity_key) DO UPDATE SET
                version = EXCLUDED.version, occurred_at_ms = EXCLUDED.occurred_at_ms,
                message_id = EXCLUDED.message_id, updated_at = EXCLUDED.updated_at`,
            [
                consumerId,
                entityKey,
                position.version ?? null,
                position.occurredAtMs ?? null,
                position.messageId,
            ],
        );
    }
}

/**
 * 64-bit transaction-scoped advisory locks. The canonical order is the ascending order of
 * the DISTINCT lock hashes (not of the keys): two keys whose `hashtextextended` collide map
 * to the same lock, so ordering by key could make two transactions acquire the same pair of
 * locks in opposite orders. Hashes are computed and sorted in one round trip, then locked
 * one by one (sequential statements make the acquisition order explicit). Hashes travel as
 * text so no driver ever has to map `bigint`, and no statement returns a `void` column.
 */
export class PostgresEntityLockProvider<TTx> implements EntityLockProvider<TTx> {
    constructor(private readonly executorFor: ExecutorFor<TTx>) {}

    async lockAll(tx: TTx, keys: readonly string[]): Promise<void> {
        const unique = sortUniqueKeys(keys);
        if (unique.length === 0) return;
        const executor = this.executorFor(tx);
        const { rows } = await executor.query<{ h: string }>(
            `SELECT s.h::text AS h FROM (SELECT DISTINCT hashtextextended(k, 0) AS h FROM unnest($1::text[]) AS k) s ORDER BY s.h`,
            [unique],
        );
        for (const { h } of rows) {
            await executor.query(
                "SELECT 1 AS locked FROM pg_advisory_xact_lock($1::text::bigint)",
                [h],
            );
        }
    }
}

// ---------------------------------------------------------------------------------------------
// Deferrals (own autocommit statements; only `fulfill` joins the domain tx).

type DeferralRow = {
    id: string;
    consumer_id: string;
    message_id: string;
    type: string;
    envelope: EventEnvelope;
    schema_version: number | null;
    state: DeferralState;
    waiting_for: string | null;
    attempts: number;
    available_at: number;
    lease_token: string | null;
    lease_expires_at: number | null;
    reason: string | null;
    last_error: string | null;
    created_at: number;
    updated_at: number;
};

function deferralColumns(q: string): string {
    return [
        `${q}.id::text AS id`,
        `${q}.consumer_id`,
        `${q}.message_id`,
        `${q}.type`,
        `${q}.envelope`,
        `${q}.schema_version`,
        `${q}.state`,
        `${q}.waiting_for`,
        `${q}.attempts`,
        `${msColumn(`${q}.available_at`)} AS available_at`,
        `${q}.lease_token`,
        `${msColumn(`${q}.lease_expires_at`)} AS lease_expires_at`,
        `${q}.reason`,
        `${q}.last_error`,
        `${msColumn(`${q}.created_at`)} AS created_at`,
        `${msColumn(`${q}.updated_at`)} AS updated_at`,
    ].join(", ");
}

function readDeferral(row: DeferralRow): DeferralRecord {
    return Object.freeze({
        id: row.id,
        consumerId: row.consumer_id,
        messageId: row.message_id,
        type: row.type,
        envelope: readEnvelope(row.envelope),
        schemaVersion: row.schema_version ?? undefined,
        state: row.state,
        waitingFor: row.waiting_for ?? undefined,
        attempts: row.attempts,
        availableAt: row.available_at,
        leaseToken: row.lease_token ?? undefined,
        leaseExpiresAt: row.lease_expires_at ?? undefined,
        reason: row.reason ?? undefined,
        lastError: row.last_error ?? undefined,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
    });
}

export class PostgresDeferralStore<TTx> implements DeferralStore<TTx> {
    readonly #d: string;
    readonly #f: string;

    constructor(
        names: TableNames,
        private readonly pool: SqlExecutor,
        private readonly executorFor: ExecutorFor<TTx>,
        private readonly now: () => number,
    ) {
        this.#d = names.table("deferrals");
        this.#f = names.table("fulfillments");
    }

    async schedule(input: ScheduleDeferralInput): Promise<ScheduleDeferralResult> {
        const { consumerId, envelope } = input;
        const now = this.now();
        const params = [
            randomUUID(),
            consumerId,
            envelope.messageId,
            envelope.type,
            envelopeJson(envelope),
            envelope.schemaVersion ?? null,
            input.waitingFor ?? null,
            input.availableAt ?? now,
            input.reason ?? null,
            now,
            input.reviveDead === true,
        ];
        // Retry covers a concurrent `complete()` deleting the conflicting row between statements.
        for (let attempt = 0; attempt < 3; attempt++) {
            const { rows } = await this.pool.query<DeferralRow & { inserted: boolean }>(
                `INSERT INTO ${this.#d} AS d (id, consumer_id, message_id, type, envelope, schema_version, state, waiting_for,
                    attempts, available_at, reason, created_at, updated_at)
                 SELECT $1::uuid, $2, $3, $4, $5::jsonb, $6::integer,
                    CASE WHEN $7::text IS NOT NULL AND NOT EXISTS (
                        SELECT 1 FROM ${this.#f} f WHERE f.consumer_id = $2 AND f.key = $7::text
                    ) THEN 'PARKED' ELSE 'PENDING' END,
                    $7::text, 0, ${tsParam(8)}, $9, ${tsParam(10)}, ${tsParam(10)}
                 ON CONFLICT (consumer_id, message_id) DO UPDATE SET
                    type = EXCLUDED.type, envelope = EXCLUDED.envelope, schema_version = EXCLUDED.schema_version,
                    state = EXCLUDED.state, waiting_for = EXCLUDED.waiting_for, attempts = 0,
                    available_at = EXCLUDED.available_at, lease_token = NULL, lease_expires_at = NULL,
                    reason = EXCLUDED.reason, last_error = NULL, updated_at = EXCLUDED.updated_at
                 WHERE d.state = 'DEAD' AND $11::boolean
                 RETURNING ${deferralColumns("d")}, (d.xmax = 0) AS inserted`,
                params,
            );
            const row = rows[0];
            if (row) return { record: readDeferral(row), created: row.inserted };
            const existing = await this.pool.query<DeferralRow>(
                `SELECT ${deferralColumns("d")} FROM ${this.#d} d WHERE d.consumer_id = $1 AND d.message_id = $2`,
                [consumerId, envelope.messageId],
            );
            const found = existing.rows[0];
            if (found) return { record: readDeferral(found), created: false };
        }
        throw new Error(
            `deferral schedule for ${consumerId}/${envelope.messageId} kept racing with deletion`,
        );
    }

    async fulfill(tx: TTx, consumerId: string, keys: readonly string[]): Promise<number> {
        const unique = sortUniqueKeys(keys);
        if (unique.length === 0) return 0;
        const executor = this.executorFor(tx);
        await executor.query(
            `INSERT INTO ${this.#f} (consumer_id, key) SELECT $1, k FROM unnest($2::text[]) AS k ON CONFLICT DO NOTHING`,
            [consumerId, unique],
        );
        const woken = await executor.query(
            `UPDATE ${this.#d} SET state = 'PENDING', available_at = LEAST(available_at, ${tsParam(3)}), updated_at = ${tsParam(3)}
             WHERE consumer_id = $1 AND state = 'PARKED' AND waiting_for = ANY($2::text[])`,
            [consumerId, unique, this.now()],
        );
        return woken.rowCount;
    }

    async isFulfilled(consumerId: string, key: string): Promise<boolean> {
        const { rows } = await this.pool.query(
            `SELECT 1 FROM ${this.#f} WHERE consumer_id = $1 AND key = $2`,
            [consumerId, key],
        );
        return rows.length > 0;
    }

    async claim(input: ClaimDeferralsInput): Promise<readonly DeferralRecord[]> {
        const { consumerId, limit, leaseMs, now } = input;
        const fulfilled = `EXISTS (SELECT 1 FROM ${this.#f} f WHERE f.consumer_id = d.consumer_id AND f.key = d.waiting_for)`;
        const effectiveAt = `CASE WHEN d.state = 'PARKED' THEN LEAST(d.available_at, ${tsParam(2)}) ELSE d.available_at END`;
        // ONE statement: candidates (PENDING due, expired CLAIMED, PARKED already fulfilled) are
        // row-locked with SKIP LOCKED and claimed. No unbounded side-update: every touched row is
        // SKIP LOCKED, so concurrent replicas never wait on each other (no deadlock). Fulfilled
        // PARKED rows beyond `limit` are picked up by the drainer's next batch.
        const { rows } = await this.pool.query<DeferralRow>(
            `WITH cand AS (
                SELECT d.id FROM ${this.#d} d
                WHERE d.consumer_id = $1 AND (
                    (d.state = 'PENDING' AND d.available_at <= ${tsParam(2)})
                    OR (d.state = 'CLAIMED' AND d.lease_expires_at <= ${tsParam(2)})
                    OR (d.state = 'PARKED' AND ${fulfilled}))
                ORDER BY ${effectiveAt}, d.created_at, d.id
                LIMIT $3
                FOR UPDATE SKIP LOCKED
            ), claimed AS (
                UPDATE ${this.#d} d SET
                    state = 'CLAIMED',
                    available_at = ${effectiveAt},
                    lease_token = gen_random_uuid()::text,
                    lease_expires_at = ${tsParam(2)} + ($4::float8) * interval '1 millisecond',
                    attempts = d.attempts + 1,
                    updated_at = ${tsParam(2)}
                FROM cand WHERE d.id = cand.id
                RETURNING ${deferralColumns("d")}
            )
            SELECT * FROM claimed ORDER BY available_at, created_at, id`,
            [consumerId, now, Math.max(0, Math.trunc(limit)), leaseMs],
        );
        return rows.map(readDeferral);
    }

    async complete(id: string, leaseToken: string): Promise<boolean> {
        if (!isUuid(id)) return false;
        const result = await this.pool.query(
            `DELETE FROM ${this.#d} WHERE id = $1::uuid AND state = 'CLAIMED' AND lease_token = $2`,
            [id, leaseToken],
        );
        return result.rowCount === 1;
    }

    async reschedule(
        id: string,
        leaseToken: string,
        input: RescheduleDeferralInput,
    ): Promise<boolean> {
        if (!isUuid(id)) return false;
        const result = await this.pool.query(
            `UPDATE ${this.#d} d SET
                state = CASE WHEN $3::text IS NOT NULL AND NOT EXISTS (
                    SELECT 1 FROM ${this.#f} f WHERE f.consumer_id = d.consumer_id AND f.key = $3::text
                ) THEN 'PARKED' ELSE 'PENDING' END,
                waiting_for = $3::text,
                available_at = ${tsParam(4)},
                last_error = COALESCE($5::text, d.last_error),
                lease_token = NULL, lease_expires_at = NULL, updated_at = ${tsParam(6)}
             WHERE d.id = $1::uuid AND d.state = 'CLAIMED' AND d.lease_token = $2`,
            [
                id,
                leaseToken,
                input.waitingFor ?? null,
                input.availableAt,
                input.error ?? null,
                this.now(),
            ],
        );
        return result.rowCount === 1;
    }

    async dead(id: string, leaseToken: string, error: string): Promise<boolean> {
        if (!isUuid(id)) return false;
        const result = await this.pool.query(
            `UPDATE ${this.#d} SET state = 'DEAD', last_error = $3, lease_token = NULL, lease_expires_at = NULL, updated_at = ${tsParam(4)}
             WHERE id = $1::uuid AND state = 'CLAIMED' AND lease_token = $2`,
            [id, leaseToken, error, this.now()],
        );
        return result.rowCount === 1;
    }

    async get(id: string): Promise<DeferralRecord | undefined> {
        if (!isUuid(id)) return undefined;
        const { rows } = await this.pool.query<DeferralRow>(
            `SELECT ${deferralColumns("d")} FROM ${this.#d} d WHERE d.id = $1::uuid`,
            [id],
        );
        const row = rows[0];
        return row && readDeferral(row);
    }
}

// ---------------------------------------------------------------------------------------------
// Dead letters (own autocommit statements).

type DeadLetterRow = {
    id: string;
    consumer_id: string;
    message_id: string;
    type: string;
    envelope: EventEnvelope;
    reason: string;
    last_error: string | null;
    occurrences: number;
    first_seen_at: number;
    last_seen_at: number;
    replayed_at: number | null;
};

const DEAD_LETTER_COLUMNS = [
    "id::text AS id",
    "consumer_id",
    "message_id",
    "type",
    "envelope",
    "reason",
    "last_error",
    "occurrences",
    `${msColumn("first_seen_at")} AS first_seen_at`,
    `${msColumn("last_seen_at")} AS last_seen_at`,
    `${msColumn("replayed_at")} AS replayed_at`,
].join(", ");

function readDeadLetter(row: DeadLetterRow): DeadLetterRecord {
    return Object.freeze({
        id: row.id,
        consumerId: row.consumer_id,
        messageId: row.message_id,
        type: row.type,
        envelope: readEnvelope(row.envelope),
        reason: row.reason,
        lastError: row.last_error ?? undefined,
        occurrences: row.occurrences,
        firstSeenAt: row.first_seen_at,
        lastSeenAt: row.last_seen_at,
        replayedAt: row.replayed_at ?? undefined,
    });
}

export class PostgresDeadLetterStore implements DeadLetterStore {
    readonly #t: string;

    constructor(
        names: TableNames,
        private readonly pool: SqlExecutor,
        private readonly now: () => number,
    ) {
        this.#t = names.table("dead_letters");
    }

    async upsert(input: UpsertDeadLetterInput): Promise<DeadLetterRecord> {
        const { rows } = await this.pool.query<DeadLetterRow>(
            `INSERT INTO ${this.#t} AS d (id, consumer_id, message_id, type, envelope, reason, last_error, occurrences, first_seen_at, last_seen_at)
             VALUES ($1::uuid, $2, $3, $4, $5::jsonb, $6, $7, 1, ${tsParam(8)}, ${tsParam(8)})
             ON CONFLICT (consumer_id, message_id) DO UPDATE SET
                occurrences = d.occurrences + 1, last_seen_at = EXCLUDED.last_seen_at, reason = EXCLUDED.reason,
                envelope = EXCLUDED.envelope, type = EXCLUDED.type,
                last_error = COALESCE(EXCLUDED.last_error, d.last_error), replayed_at = NULL
             RETURNING ${DEAD_LETTER_COLUMNS}`,
            [
                randomUUID(),
                input.consumerId,
                input.envelope.messageId,
                input.envelope.type,
                envelopeJson(input.envelope),
                input.reason,
                input.error ?? null,
                this.now(),
            ],
        );
        const row = rows[0];
        if (!row) throw new Error("dead-letter upsert returned no row");
        return readDeadLetter(row);
    }

    async get(id: string): Promise<DeadLetterRecord | undefined> {
        if (!isUuid(id)) return undefined;
        const { rows } = await this.pool.query<DeadLetterRow>(
            `SELECT ${DEAD_LETTER_COLUMNS} FROM ${this.#t} WHERE id = $1::uuid`,
            [id],
        );
        const row = rows[0];
        return row && readDeadLetter(row);
    }

    async list(input: ListDeadLettersInput): Promise<DeadLetterPage> {
        const after = parseCursor(input.cursor);
        const limit = Math.max(0, Math.trunc(input.limit));
        const { rows } = await this.pool.query<DeadLetterRow>(
            `SELECT ${DEAD_LETTER_COLUMNS} FROM ${this.#t}
             WHERE consumer_id = $1 AND ($2::float8 IS NULL OR (first_seen_at, id) > (${tsParam(2)}, $3::uuid))
             ORDER BY first_seen_at, id LIMIT $4`,
            [input.consumerId, after?.firstSeenAt ?? null, after?.id ?? null, limit + 1],
        );
        const items = rows.slice(0, limit).map(readDeadLetter);
        const last = items[items.length - 1];
        return {
            items,
            nextCursor:
                last && rows.length > items.length ? `${last.firstSeenAt}:${last.id}` : undefined,
        };
    }

    async markReplayed(id: string): Promise<boolean> {
        if (!isUuid(id)) return false;
        const result = await this.pool.query(
            `UPDATE ${this.#t} SET replayed_at = ${tsParam(2)} WHERE id = $1::uuid`,
            [id, this.now()],
        );
        return result.rowCount === 1;
    }

    async delete(id: string): Promise<boolean> {
        if (!isUuid(id)) return false;
        const result = await this.pool.query(`DELETE FROM ${this.#t} WHERE id = $1::uuid`, [id]);
        return result.rowCount === 1;
    }
}

function parseCursor(cursor: string | undefined): { firstSeenAt: number; id: string } | undefined {
    if (cursor === undefined) return undefined;
    const at = cursor.indexOf(":");
    const firstSeenAt = Number.parseInt(cursor.slice(0, at), 10);
    const id = cursor.slice(at + 1);
    return at > 0 && Number.isFinite(firstSeenAt) && isUuid(id) ? { firstSeenAt, id } : undefined;
}
