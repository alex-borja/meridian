import amqp from "amqplib";
import { engine } from "../shared/engine";
import { toEnvelope } from "../shared/envelope";

const MAIN = "orders";
const RETRY = "orders.retry";
const DEAD = "orders.dead";
const RETRY_DELAY_MS = 5_000;

const connection = await amqp.connect(process.env.AMQP_URL ?? "amqp://localhost");
const channel = await connection.createChannel();

// Topology: MAIN --nack(requeue=false)--> orders.retry.dlx -> RETRY (TTL) --expires--> default
// exchange -> MAIN. No hot requeue loop: a failed message waits RETRY_DELAY_MS in the retry queue.
await channel.assertExchange("orders.retry.dlx", "direct", { durable: true });
await channel.assertQueue(MAIN, {
    durable: true,
    arguments: {
        "x-dead-letter-exchange": "orders.retry.dlx",
        "x-dead-letter-routing-key": RETRY,
    },
});
await channel.assertQueue(RETRY, {
    durable: true,
    arguments: {
        "x-message-ttl": RETRY_DELAY_MS,
        "x-dead-letter-exchange": "", // default exchange: routes by queue name, back to MAIN
        "x-dead-letter-routing-key": MAIN,
    },
});
await channel.bindQueue(RETRY, "orders.retry.dlx", RETRY);
await channel.assertQueue(DEAD, { durable: true }); // poison messages end here
await channel.prefetch(10); // max unacked messages in flight

/** Completed dead-letter round trips through MAIN; RabbitMQ counts them in the `x-death` header. */
function deliveries(headers: amqp.MessageProperties["headers"]): number {
    const deaths = (headers?.["x-death"] ?? []) as {
        queue: string;
        reason: string;
        count: number;
    }[];
    return deaths
        .filter((d) => d.queue === MAIN && d.reason === "rejected")
        .reduce((sum, d) => sum + Number(d.count), 0);
}

await engine.start();
/** Poison path: park the raw message in DEAD and ack it (never requeued, so it cannot loop). */
const park = (msg: amqp.ConsumeMessage) => {
    channel.sendToQueue(DEAD, msg.content, { ...msg.properties, persistent: true });
    return channel.ack(msg);
};

const { consumerTag } = await channel.consume(MAIN, async (msg) => {
    if (!msg) return; // consumer cancelled by the broker
    let payload: unknown;
    try {
        payload = JSON.parse(msg.content.toString("utf8"));
    } catch {
        payload = undefined; // handled below as poison
    }
    const envelope =
        payload === undefined
            ? undefined
            : toEnvelope({ id: msg.properties.messageId, type: msg.properties.type, payload });
    if (!envelope) {
        // Poison (bad JSON, no message_id/type): retrying cannot help. Park it in DEAD and ack;
        // a nack(requeue=false) here would route it through the retry queue and loop forever.
        return park(msg);
    }

    const result = await engine.process(envelope, {
        attempt: deliveries(msg.properties.headers) + 1,
    });
    if (result.status === "rejected") return park(msg); // malformed envelope: non-retryable
    if (result.status === "retryable_error")
        channel.nack(msg, false, false); // -> retry queue (TTL) -> back to MAIN
    else channel.ack(msg); // applied, duplicate, deferred, dead_lettered, ...
});

process.once("SIGTERM", async () => {
    await channel.cancel(consumerTag); // 1. stop new deliveries (in-flight handlers keep running)
    await engine.stop(); // 2. let the engine finish its work
    await channel.close(); // 3. then close the channel and
    await connection.close(); // 4. the connection
});
