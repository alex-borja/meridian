import { randomUUID } from "node:crypto";
import type { StandardSchemaV1 } from "@meridian/core";
import { ensureSchema } from "@meridian/postgres";
import { Pool } from "pg";

/** Explicit test-only connection string (never read by package code). */
export const PG_URL =
    process.env["MERIDIAN_TEST_PG_URL"] ??
    "postgres://meridian:meridian@localhost:55432/meridian_test";
export const SCHEMA = "meridian_it";

export function newPool(max = 10): Pool {
    const pool = new Pool({ connectionString: PG_URL, max });
    pool.on("error", () => undefined);
    return pool;
}

/** True in CI or with `MERIDIAN_REQUIRE_POSTGRES=1`: an unreachable database is then a hard failure. */
export const POSTGRES_REQUIRED =
    process.env["CI"] === "true" || process.env["MERIDIAN_REQUIRE_POSTGRES"] === "1";

/**
 * Resolves false (and logs why) when the test database is unreachable, so local runs skip.
 * Throws instead when {@link POSTGRES_REQUIRED}, so CI can never pass by silently skipping.
 */
export async function pgReachable(): Promise<boolean> {
    const pool = newPool(1);
    try {
        await pool.query("SELECT 1");
        return true;
    } catch (error) {
        if (POSTGRES_REQUIRED) {
            throw new Error(
                `[integration] Postgres is REQUIRED (CI=true or MERIDIAN_REQUIRE_POSTGRES=1) but unreachable at ${PG_URL}: ${String(error)}`,
                { cause: error },
            );
        }
        console.warn(
            `[integration] Postgres unreachable at ${PG_URL} (${String(error)}); skipping. Run: docker compose -f docker-compose.test.yaml up -d --wait`,
        );
        return false;
    } finally {
        await pool.end().catch(() => undefined);
    }
}

export async function prepareSchema(pool: Pool): Promise<void> {
    await ensureSchema(pool, { schema: SCHEMA });
    await pool.query(`
        CREATE TABLE IF NOT EXISTS ${SCHEMA}.it_rows (consumer text NOT NULL, id text NOT NULL, name text, PRIMARY KEY (consumer, id));
        CREATE TABLE IF NOT EXISTS ${SCHEMA}.it_log (seq bigserial PRIMARY KEY, consumer text NOT NULL, value text NOT NULL);
        CREATE TABLE IF NOT EXISTS ${SCHEMA}.it_counter (consumer text PRIMARY KEY, n integer NOT NULL);
    `);
}

export function consumer(): string {
    return `it-${randomUUID().slice(0, 8)}`;
}

export function objectSchema<T extends { id: string }>(): StandardSchemaV1<unknown, T> {
    return {
        "~standard": {
            version: 1,
            vendor: "test",
            validate: (value) =>
                typeof value === "object" &&
                value !== null &&
                typeof (value as { id?: unknown }).id === "string"
                    ? { value: value as T }
                    : { issues: [{ message: "expected { id: string }" }] },
        },
    };
}
