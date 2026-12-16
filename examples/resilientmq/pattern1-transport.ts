import type { DeliveryOutcome, OutboxRecord } from "@meridian/events/outbox";
import { ResilientConsumer, ResilientEventPublisher } from "@resilientmq/core";
import { engine } from "../shared/engine";
import { toEnvelope } from "../shared/envelope";
import { orderPlaced } from "../shared/events";

const connection = process.env.AMQP_URL ?? "amqp://localhost";
const exchange = { name: "domain.events", type: "topic", options: { durable: true } } as const;

// --- Inbound: ResilientMQ is the pipe (retry queue, DLQ, shutdown); Meridian owns dedup + convergence.
// No `store`: the transport keeps no inbox, so there is one source of truth for "already processed".
export const consumer = new ResilientConsumer({
    connection,
    serviceId: "billing-worker",
    consumeQueue: {
        queue: "billing.orders",
        options: { durable: true },
        exchanges: [{ ...exchange, routingKey: "order.*" }],
    },
    retryQueue: { queue: "billing.orders.retry", ttlMs: 5_000, maxAttempts: 5 },
    deadLetterQueue: { queue: "billing.orders.dead" },
    prefetch: 20,
    eventsToProcess: [orderPlaced.type].map((type) => ({
        type,
        handler: async (event, { attempt }) => {
            const envelope = toEnvelope({ id: event.messageId, type, payload: event.payload });
            if (!envelope) {
                // Poison: a missing id can never succeed. Resolving acks it, so it is not retried.
                console.error("dropping event without messageId", type);
                return;
            }
            const result = await engine.process(
                envelope,
                { attempt }, // engine.retry.maxAttempts (5) matches retryQueue.maxAttempts
            );
            if (result.status === "rejected") {
                console.error("rejected", envelope.messageId, result.reason);
                return; // non-retryable: resolving acks it
            }
            // Throw -> ResilientMQ rejects into the retry queue; any other status resolves -> ack.
            if (result.status === "retryable_error") throw result.error ?? new Error(result.reason);
        },
    })),
});

// --- Outbound: Meridian's outbox relay hands batches to a confirmed ResilientMQ publish.
const publisher = new ResilientEventPublisher({ connection, exchange, instantPublish: true });

export async function deliverBatch(records: readonly OutboxRecord[]): Promise<DeliveryOutcome[]> {
    const outcomes: DeliveryOutcome[] = [];
    for (const { envelope, key } of records) {
        try {
            // Resolves only after a positive broker confirm; unroutable publishes reject.
            await publisher.publish({
                messageId: envelope.messageId,
                type: envelope.type,
                routingKey: key ?? envelope.type,
                payload: envelope.payload,
            });
            outcomes.push({ status: "delivered" });
        } catch (error) {
            outcomes.push({ status: "retry", error }); // relay re-claims with backoff
        }
    }
    return outcomes;
}

// Wiring (needs `createPostgresStorage`, see ../nestjs-prisma):
//   const relay = createOutboxRelay({ store: storage.outbox, deliverBatch, notifier });
//   await consumer.start(); await relay.start();
//   on SIGTERM: await consumer.stop(); await relay.stop(); await publisher.disconnect();
