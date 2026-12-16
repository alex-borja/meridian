import { createEventEngine } from "@meridian/events";
import { createPostgresStorage } from "@meridian/postgres";
import { prismaTransactions } from "@meridian/postgres/prisma";
import { PrismaPg } from "@prisma/adapter-pg";
import { ResilientConsumer } from "@resilientmq/core";
import { createPrismaEventStores } from "@resilientmq/prisma-connector";
import pg from "pg";
import { PrismaClient } from "../prisma/generated/client.js";
import { toEnvelope } from "../shared/envelope";
import { orderPlaced } from "../shared/events";

const url = process.env.DATABASE_URL!;
const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });

// Transport ledger: connector tables (resilientmq_inbox_events / _outbox_events) give
// ResilientMQ replica-safe leases and fencing so two workers never run the same delivery.
const stores = createPrismaEventStores({ client: prisma, namespace: "billing" });

// Convergence: Meridian's own tables, in the SAME database and the SAME Prisma client, so the
// handler's domain write, Meridian's inbox/watermark rows and `ctx.publish` share one transaction.
const engine = createEventEngine({
    consumerId: "billing",
    storage: createPostgresStorage({
        pool: new pg.Pool({ connectionString: url }),
        transactions: prismaTransactions(prisma),
    }),
    retry: { maxAttempts: 5 },
}).handle(orderPlaced, async (order, ctx) => {
    await ctx.tx.order.upsert({
        where: { id: order.id },
        create: order,
        update: order,
    });
});

export const consumer = new ResilientConsumer({
    connection: process.env.AMQP_URL ?? "amqp://localhost",
    serviceId: "billing-worker",
    consumeQueue: { queue: "billing.orders", options: { durable: true } },
    retryQueue: { queue: "billing.orders.retry", ttlMs: 5_000, maxAttempts: 5 },
    deadLetterQueue: { queue: "billing.orders.dead" },
    ...stores.consumerOptions, // { store, metricsSink? }: the connector's lease-fenced inbox
    eventsToProcess: [
        {
            type: orderPlaced.type,
            handler: async (event, { attempt }) => {
                const envelope = toEnvelope({
                    id: event.messageId,
                    type: orderPlaced.type,
                    payload: event.payload,
                });
                if (!envelope) {
                    // Poison: a missing id can never succeed. Resolving acks it, so no retry loop.
                    console.error("dropping event without messageId");
                    return;
                }
                const result = await engine.process(envelope, { attempt });
                if (result.status === "rejected") {
                    console.error("rejected", envelope.messageId, result.reason);
                    return; // non-retryable: resolving acks it
                }
                if (result.status === "retryable_error")
                    throw result.error ?? new Error(result.reason);
            },
        },
    ],
});
