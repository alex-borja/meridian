import { createHmac, timingSafeEqual } from "node:crypto";
import type { EventEngine, EventEnvelope } from "@meridian/events";
import Fastify, { type FastifyInstance } from "fastify";
import { toEnvelope } from "../shared/envelope";

export interface WebhookAppOptions {
    readonly engine: Pick<EventEngine<unknown>, "process">;
    /** HMAC-SHA256 key shared with the sender. Required: never fall back to a known key. */
    readonly secret: string;
}

/** Fastify app: verify the HMAC over the RAW bytes, then hand the envelope to Meridian. */
export function buildWebhookApp({ engine, secret }: WebhookAppOptions): FastifyInstance {
    if (secret === "") throw new Error("webhook secret is required");
    const app = Fastify();

    // Keep the exact bytes: the HMAC is computed over the raw body, not over re-serialized JSON.
    app.addContentTypeParser("application/json", { parseAs: "buffer" }, (_req, body, done) =>
        done(null, body),
    );

    const validSignature = (raw: Buffer, header: string | undefined): boolean => {
        const expected = createHmac("sha256", secret).update(raw).digest();
        const given = Buffer.from((header ?? "").replace(/^sha256=/, ""), "hex");
        return given.length === expected.length && timingSafeEqual(given, expected);
    };

    app.post("/webhooks/orders", async (req, reply) => {
        const raw = req.body as Buffer;
        if (!validSignature(raw, req.headers["x-signature"] as string | undefined)) {
            return reply.code(401).send({ error: "bad signature" }); // BEFORE any parsing/processing
        }
        let envelope: EventEnvelope | undefined;
        try {
            const body = JSON.parse(raw.toString("utf8")) as {
                id?: unknown;
                type?: unknown;
                data?: unknown;
            };
            envelope = toEnvelope({ id: body.id, type: body.type, payload: body.data });
        } catch {
            return reply.code(400).send({ error: "invalid json" });
        }
        // Missing id/type can never succeed: 400 (sender stops) instead of 503 (sender retries forever).
        if (!envelope) return reply.code(400).send({ error: "missing id or type" });

        const result = await engine.process(envelope); // never throws
        switch (result.status) {
            case "rejected": // malformed envelope: non-retryable
                return reply.code(400).send({ status: result.status, reason: result.reason });
            case "retryable_error":
                return reply.code(503).header("retry-after", "30").send({ status: result.status });
            case "deferred":
            case "dead_lettered": // persisted by Meridian; the sender must not retry
                return reply.code(202).send({ status: result.status });
            default:
                return reply.code(200).send({ status: result.status });
        }
    });
    return app;
}
