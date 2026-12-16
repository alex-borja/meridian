import "reflect-metadata";
import { createEventEngine, type EventEnvelope } from "@meridian/events";
import { createPostgresStorage } from "@meridian/postgres";
import { prismaTransactions } from "@meridian/postgres/prisma";
import {
    Controller,
    Inject,
    Injectable,
    Module,
    type OnApplicationShutdown,
    type OnModuleInit,
} from "@nestjs/common";
import { EventPattern, Payload } from "@nestjs/microservices";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { PrismaClient } from "../prisma/generated/client.js";
import { toEnvelope } from "../shared/envelope";
import { orderPlaced } from "../shared/events";

const url = process.env.DATABASE_URL!;
const buildEngine = (prisma: PrismaClient, pool: pg.Pool) =>
    createEventEngine({
        consumerId: "billing",
        storage: createPostgresStorage({ pool, transactions: prismaTransactions(prisma) }),
    }).handle(orderPlaced, async (order, ctx) => {
        await ctx.tx.order.upsert({ where: { id: order.id }, create: order, update: order });
    });
export type Engine = ReturnType<typeof buildEngine>;
export const ENGINE = Symbol("MERIDIAN_ENGINE");

@Injectable()
class EngineLifecycle implements OnModuleInit, OnApplicationShutdown {
    constructor(@Inject(ENGINE) private readonly engine: Engine) {}
    onModuleInit = () => this.engine.start(); // deferral drainer + wake subscription
    onApplicationShutdown = () => this.engine.stop(); // needs app.enableShutdownHooks()
}

@Controller()
export class OrdersController {
    constructor(@Inject(ENGINE) private readonly engine: Engine) {}

    @EventPattern("order.placed") // Kafka / RMQ / NATS / ...: payload is the envelope as published
    async onOrder(@Payload() envelope: Partial<EventEnvelope> | undefined): Promise<void> {
        const valid = toEnvelope({
            id: envelope?.messageId,
            type: envelope?.type,
            payload: envelope?.payload,
            occurredAt: envelope?.occurredAt,
            schemaVersion: envelope?.schemaVersion,
            headers: envelope?.headers,
        });
        if (!valid) {
            // Poison: a missing id can never succeed. Returning acks it instead of redelivering forever.
            console.error("dropping message without messageId or type");
            return;
        }
        const result = await this.engine.process(valid);
        // Throwing makes Nest's transport redeliver (Kafka: offset not committed; RMQ: nack).
        if (result.status === "rejected") {
            console.error("rejected", valid.messageId, result.reason);
            return; // non-retryable: returning acks it
        }
        if (result.status === "retryable_error") throw result.error ?? new Error(result.reason);
    }
}

@Module({
    controllers: [OrdersController],
    providers: [
        {
            provide: ENGINE,
            useFactory: () =>
                buildEngine(
                    new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) }),
                    new pg.Pool({ connectionString: url }),
                ),
        },
        EngineLifecycle,
    ],
})
export class AppModule {}
