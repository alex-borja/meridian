import { Kafka, type IHeaders } from "kafkajs";
import { engine } from "../shared/engine";
import { toEnvelope } from "../shared/envelope";

const kafka = new Kafka({ clientId: "billing", brokers: ["localhost:9092"] });
const consumer = kafka.consumer({ groupId: "billing" });
// BEST-EFFORT attempt counter: kafkajs exposes no delivery count, so this lives in process memory
// and resets on restart or partition rebalance (the engine then restarts its attempts from 1, so
// a poison message can get up to `retry.maxAttempts` more tries after each reset). It is a safety
// net, not an exact limit. For a durable count, carry it in the message itself (publish retries
// to a retry topic with an `attempt` header) or keep it in a store keyed by topic:partition:offset.
const tries = new Map<string, number>();

const header = (headers: IHeaders | undefined, name: string): string | undefined =>
    headers?.[name]?.toString();

await engine.start();
await consumer.connect();
await consumer.subscribe({ topics: ["orders"], fromBeginning: false });
await consumer.run({
    eachMessage: async ({ topic, partition, message }) => {
        const position = `${topic}:${partition}:${message.offset}`;
        let payload: unknown;
        try {
            payload = JSON.parse(message.value?.toString() ?? "null");
        } catch {
            console.error("skipping message with invalid JSON", position);
            return; // poison: returning commits the offset
        }
        const envelope = toEnvelope({
            id: header(message.headers, "message-id") ?? position,
            type: header(message.headers, "type"),
            payload,
            occurredAt: Number(message.timestamp),
        });
        if (!envelope) {
            console.error("skipping message without type", position);
            return; // poison: returning commits the offset (publish it to a DLQ topic if you need it)
        }
        const attempt = (tries.get(position) ?? 0) + 1;
        tries.set(position, attempt);

        const result = await engine.process(envelope, { attempt });
        // Throwing keeps the offset uncommitted: kafkajs retries this message (with backoff).
        if (result.status === "rejected") {
            console.error("rejected", position, result.reason);
            return; // non-retryable: returning commits the offset
        }
        if (result.status === "retryable_error") throw result.error ?? new Error(result.reason);
        tries.delete(position);
    },
});

process.once("SIGTERM", async () => {
    await consumer.disconnect(); // finishes the in-flight message, commits offsets
    await engine.stop();
});
