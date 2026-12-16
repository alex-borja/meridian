import type { Pool } from "pg";
import { tableNames, type TableNames, type TableNamingOptions } from "./sql.js";

/**
 * One forward-only, additive (Expand-and-Contract) migration. Never edit a shipped
 * migration; add a new version instead. `up` is a multi-statement script.
 */
export interface Migration {
    readonly version: number;
    readonly name: string;
    readonly up: string;
}

function initialMigration(n: TableNames): string {
    const t = n.table.bind(n);
    const i = n.ident.bind(n);
    return `
CREATE TABLE IF NOT EXISTS ${t("inbox")} (
    consumer_id text NOT NULL,
    message_id text NOT NULL,
    processed_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (consumer_id, message_id)
);
CREATE INDEX IF NOT EXISTS ${i("inbox_processed_at_idx")} ON ${t("inbox")} (processed_at);

CREATE TABLE IF NOT EXISTS ${t("watermarks")} (
    consumer_id text NOT NULL,
    entity_key text NOT NULL,
    aspect text NOT NULL,
    version bigint,
    occurred_at_ms bigint,
    message_id text NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (consumer_id, entity_key, aspect)
);
CREATE INDEX IF NOT EXISTS ${i("watermarks_updated_at_idx")} ON ${t("watermarks")} (updated_at);

CREATE TABLE IF NOT EXISTS ${t("tombstones")} (
    consumer_id text NOT NULL,
    entity_key text NOT NULL,
    version bigint,
    occurred_at_ms bigint,
    message_id text NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (consumer_id, entity_key)
);

CREATE TABLE IF NOT EXISTS ${t("deferrals")} (
    id uuid PRIMARY KEY,
    consumer_id text NOT NULL,
    message_id text NOT NULL,
    type text NOT NULL,
    envelope jsonb NOT NULL,
    schema_version integer,
    state text NOT NULL CHECK (state IN ('PENDING', 'PARKED', 'CLAIMED', 'DEAD')),
    waiting_for text,
    attempts integer NOT NULL DEFAULT 0,
    available_at timestamptz NOT NULL,
    lease_token text,
    lease_expires_at timestamptz,
    reason text,
    last_error text,
    created_at timestamptz NOT NULL,
    updated_at timestamptz NOT NULL,
    CONSTRAINT ${i("deferrals_consumer_message_key")} UNIQUE (consumer_id, message_id)
);
CREATE INDEX IF NOT EXISTS ${i("deferrals_claim_idx")} ON ${t("deferrals")} (consumer_id, available_at, created_at, id) WHERE state = 'PENDING';
CREATE INDEX IF NOT EXISTS ${i("deferrals_lease_idx")} ON ${t("deferrals")} (consumer_id, lease_expires_at) WHERE state = 'CLAIMED';
CREATE INDEX IF NOT EXISTS ${i("deferrals_parked_idx")} ON ${t("deferrals")} (consumer_id, waiting_for) WHERE state = 'PARKED';

CREATE TABLE IF NOT EXISTS ${t("fulfillments")} (
    consumer_id text NOT NULL,
    key text NOT NULL,
    fulfilled_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (consumer_id, key)
);
CREATE INDEX IF NOT EXISTS ${i("fulfillments_fulfilled_at_idx")} ON ${t("fulfillments")} (fulfilled_at);

CREATE TABLE IF NOT EXISTS ${t("dead_letters")} (
    id uuid PRIMARY KEY,
    consumer_id text NOT NULL,
    message_id text NOT NULL,
    type text NOT NULL,
    envelope jsonb NOT NULL,
    reason text NOT NULL,
    last_error text,
    occurrences integer NOT NULL DEFAULT 1,
    first_seen_at timestamptz NOT NULL,
    last_seen_at timestamptz NOT NULL,
    replayed_at timestamptz,
    CONSTRAINT ${i("dead_letters_consumer_message_key")} UNIQUE (consumer_id, message_id)
);
CREATE INDEX IF NOT EXISTS ${i("dead_letters_list_idx")} ON ${t("dead_letters")} (consumer_id, first_seen_at, id);
`;
}

/** Additive: the opt-in transactional outbox (FR-7). Unused tables cost nothing. */
function outboxMigration(n: TableNames): string {
    const t = n.table.bind(n);
    const i = n.ident.bind(n);
    return `
CREATE TABLE IF NOT EXISTS ${t("outbox")} (
    id uuid PRIMARY KEY,
    seq bigint GENERATED ALWAYS AS IDENTITY,
    stream text NOT NULL,
    message_id text NOT NULL,
    type text NOT NULL,
    envelope jsonb NOT NULL,
    partition_key text,
    state text NOT NULL CHECK (state IN ('PENDING', 'CLAIMED', 'DELIVERED', 'DEAD')),
    attempts integer NOT NULL DEFAULT 0,
    available_at timestamptz NOT NULL,
    lease_token text,
    lease_expires_at timestamptz,
    last_error text,
    created_at timestamptz NOT NULL,
    updated_at timestamptz NOT NULL,
    delivered_at timestamptz,
    CONSTRAINT ${i("outbox_stream_message_key")} UNIQUE (stream, message_id)
);
CREATE INDEX IF NOT EXISTS ${i("outbox_claim_idx")} ON ${t("outbox")} (stream, available_at, seq) WHERE state = 'PENDING';
CREATE INDEX IF NOT EXISTS ${i("outbox_lease_idx")} ON ${t("outbox")} (stream, lease_expires_at) WHERE state = 'CLAIMED';
CREATE INDEX IF NOT EXISTS ${i("outbox_delivered_idx")} ON ${t("outbox")} (delivered_at) WHERE state = 'DELIVERED';
`;
}

/**
 * Versioned SQL migrations for your own migration tool (Prisma/Drizzle/Flyway/...).
 * Each script is idempotent (`IF NOT EXISTS`); never edit a shipped one.
 */
export function exportMigrations(options: TableNamingOptions = {}): readonly Migration[] {
    const names = tableNames(options);
    return Object.freeze([
        Object.freeze({ version: 1, name: "001_initial", up: initialMigration(names) }),
        Object.freeze({ version: 2, name: "002_outbox", up: outboxMigration(names) }),
    ]);
}

export interface EnsureSchemaResult {
    /** Versions applied by this call (empty when already up to date). */
    readonly applied: readonly number[];
}

/**
 * Opt-in (dev/tests) migration runner: applies pending migrations, each in its own tx,
 * serialized across processes by a session `pg_advisory_lock`. Idempotent.
 */
export async function ensureSchema(
    pool: Pool,
    options: TableNamingOptions = {},
): Promise<EnsureSchemaResult> {
    const names = tableNames(options);
    const ledger = names.table("schema_migrations");
    const lockKey = `meridian:migrations:${names.schema}:${names.prefix}`;
    const client = await pool.connect();
    let healthy = false;
    try {
        await client.query("SELECT pg_advisory_lock(hashtextextended($1, 0))", [lockKey]);
        try {
            await client.query(`CREATE SCHEMA IF NOT EXISTS "${names.schema}"`);
            await client.query(
                `CREATE TABLE IF NOT EXISTS ${ledger} (version integer PRIMARY KEY, name text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())`,
            );
            const done = await client.query<{ version: number }>(`SELECT version FROM ${ledger}`);
            const appliedVersions = new Set(done.rows.map((r) => r.version));
            const applied: number[] = [];
            for (const migration of exportMigrations(options)) {
                if (appliedVersions.has(migration.version)) continue;
                await client.query("BEGIN");
                try {
                    await client.query(migration.up);
                    await client.query(`INSERT INTO ${ledger} (version, name) VALUES ($1, $2)`, [
                        migration.version,
                        migration.name,
                    ]);
                    await client.query("COMMIT");
                } catch (error) {
                    await client.query("ROLLBACK");
                    throw error;
                }
                applied.push(migration.version);
            }
            healthy = true;
            return { applied };
        } finally {
            await client
                .query("SELECT pg_advisory_unlock(hashtextextended($1, 0))", [lockKey])
                .catch(() => {
                    healthy = false;
                });
        }
    } finally {
        client.release(!healthy);
    }
}
