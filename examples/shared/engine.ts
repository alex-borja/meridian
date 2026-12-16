import { createEventEngine } from "@meridian/events";
import { createPostgresStorage, ensureSchema } from "@meridian/postgres";
import pg from "pg";
import { orderPlaced } from "./events";

/**
 * Postgres-backed engine. Real storage matters for the transport recipes: they ack `deferred` and
 * `dead_lettered`, which is only safe because those messages are persisted (inbox, deferral and
 * dead-letter tables). With in-memory storage they would be lost on restart.
 */
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
await ensureSchema(pool); // idempotent and advisory-locked; in production run migrations instead

export const engine = createEventEngine({
    consumerId: "billing",
    storage: createPostgresStorage({ pool }),
    retry: { maxAttempts: 5 }, // pass the broker delivery count as `process(env, { attempt })`
}).handle(orderPlaced, async (order) => {
    console.log("order applied", order.id, order.version);
});
