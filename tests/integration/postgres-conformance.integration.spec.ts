import { createPostgresStorage } from "@meridian/postgres";
import { runStorageConformanceSuite } from "@meridian/testing";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, it } from "vitest";
import { newPool, pgReachable, prepareSchema, SCHEMA } from "./postgres-helpers.js";

const reachable = await pgReachable();

describe.skipIf(!reachable)("@meridian/postgres storage TCK (live Postgres 16)", () => {
    let pool: Pool;
    beforeAll(async () => {
        pool = newPool();
        await pool.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
        await prepareSchema(pool);
    });
    afterAll(async () => {
        await pool?.end();
    });

    // Identical cases to the InMemoryStorage run in packages/testing/tests (LSP parity).
    runStorageConformanceSuite(
        ({ clock }) => {
            const storage = createPostgresStorage({ pool, schema: SCHEMA, now: clock.now });
            return { storage, outbox: storage.outbox };
        },
        { name: "PostgresStorage", describe, it },
    );
});
