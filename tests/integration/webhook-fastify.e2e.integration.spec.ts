/**
 * End-to-end: the `examples/webhook-fastify` recipe (real Fastify app, `app.inject`) against live
 * Postgres. Requires `cd examples && npm install` (Fastify lives in the examples project).
 */
import { createHmac } from "node:crypto";
import type { EventEngine, EventEnvelope } from "@meridian/events";
import { createEventEngine, defineEvent } from "@meridian/events";
import { createPostgresStorage, type PgTransaction } from "@meridian/postgres";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildWebhookApp } from "../../examples/webhook-fastify/app.js";
import {
    consumer,
    newPool,
    objectSchema,
    pgReachable,
    prepareSchema,
    SCHEMA,
} from "./postgres-helpers.js";

const reachable = await pgReachable();
const SECRET = "e2e-secret";

interface Order {
    readonly id: string;
    readonly total: number;
    readonly version: number;
}
const orderPlaced = defineEvent({
    type: "order.placed",
    mode: "state",
    schema: objectSchema<Order>(),
    entity: (p) => ({ type: "order", id: p.id }),
    version: (p) => p.version,
});

const sign = (body: string, secret = SECRET): string =>
    `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
const webhook = (id: string, order: Order): string =>
    JSON.stringify({ id, type: "order.placed", data: order });

describe.skipIf(!reachable)("examples/webhook-fastify end-to-end (live Postgres 16)", () => {
    let pool: Pool;
    let engine: EventEngine<PgTransaction>;
    let processCalls = 0;
    let app: ReturnType<typeof buildWebhookApp>;
    const consumerId = consumer();

    const post = (body: string, signature = sign(body)) =>
        app.inject({
            method: "POST",
            url: "/webhooks/orders",
            headers: { "content-type": "application/json", "x-signature": signature },
            payload: body,
        });
    const orders = async () =>
        (
            await pool.query<{ id: string; total: number; version: number }>(
                `SELECT id, total::float8 AS total, version FROM ${SCHEMA}.e2e_orders WHERE consumer = $1 ORDER BY id`,
                [consumerId],
            )
        ).rows;
    const applies = async () =>
        Number(
            (
                await pool.query<{ n: string }>(
                    `SELECT count(*) AS n FROM ${SCHEMA}.it_log WHERE consumer = $1`,
                    [consumerId],
                )
            ).rows[0]?.n,
        );

    beforeAll(async () => {
        pool = newPool();
        await prepareSchema(pool);
        await pool.query(
            `CREATE TABLE IF NOT EXISTS ${SCHEMA}.e2e_orders (consumer text NOT NULL, id text NOT NULL, total numeric NOT NULL, version integer NOT NULL, PRIMARY KEY (consumer, id))`,
        );
        engine = createEventEngine({
            consumerId,
            storage: createPostgresStorage({ pool, schema: SCHEMA }),
        }).handle(orderPlaced, async (o, ctx) => {
            await ctx.tx.client.query(
                `INSERT INTO ${SCHEMA}.e2e_orders (consumer, id, total, version) VALUES ($1, $2, $3, $4)
                 ON CONFLICT (consumer, id) DO UPDATE SET total = EXCLUDED.total, version = EXCLUDED.version`,
                [consumerId, o.id, o.total, o.version],
            );
            await ctx.tx.client.query(
                `INSERT INTO ${SCHEMA}.it_log (consumer, value) VALUES ($1, $2)`,
                [consumerId, `${o.id}@${o.version}`],
            );
        });
        const counted = {
            process: (envelope: EventEnvelope) => {
                processCalls++;
                return engine.process(envelope);
            },
        };
        app = buildWebhookApp({ engine: counted, secret: SECRET });
        await app.ready();
    });

    afterAll(async () => {
        await app?.close();
        await engine?.stop();
        await pool?.end();
    });

    it("rejects a bad HMAC with 401 before the engine or the database is touched", async () => {
        const body = webhook("w-forged", { id: "o1", total: 1, version: 99 });
        const forged = await post(body, sign(body, "attacker-key"));
        const missing = await post(body, "");
        const tampered = await post(body.replace('"total":1', '"total":1000'), sign(body));

        expect([forged.statusCode, missing.statusCode, tampered.statusCode]).toEqual([
            401, 401, 401,
        ]);
        expect(processCalls).toBe(0);
        expect(await orders()).toEqual([]);
        const inbox = await pool.query(
            `SELECT 1 FROM ${SCHEMA}.meridian_inbox WHERE consumer_id = $1`,
            [consumerId],
        );
        expect(inbox.rowCount).toBe(0);
    });

    it("rejects a signed webhook without an id with 400 (never retried)", async () => {
        const res = await post(JSON.stringify({ type: "order.placed", data: { id: "o1" } }));
        expect(res.statusCode).toBe(400);
        expect(processCalls).toBe(0);
    });

    it("out-of-order and duplicate signed webhooks converge in Postgres", async () => {
        const v1 = webhook("w1", { id: "o1", total: 10, version: 1 });
        const v2 = webhook("w2", { id: "o1", total: 20, version: 2 });
        const v3 = webhook("w3", { id: "o1", total: 30, version: 3 });
        const other = webhook("w4", { id: "o2", total: 5, version: 1 });

        const statuses: string[] = [];
        for (const body of [v3, v1, other, v3, v2, other]) {
            const res = await post(body);
            expect(res.statusCode).toBe(200);
            statuses.push((res.json() as { status: string }).status);
        }

        expect(statuses).toEqual([
            "applied",
            "stale_ignored",
            "applied",
            "duplicate",
            "stale_ignored",
            "duplicate",
        ]);
        expect(await orders()).toEqual([
            { id: "o1", total: 30, version: 3 },
            { id: "o2", total: 5, version: 1 },
        ]);
        expect(await applies()).toBe(2); // the handler ran exactly once per winning event
    });
});
