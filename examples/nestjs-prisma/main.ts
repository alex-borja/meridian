import { NestFactory } from "@nestjs/core";
import { Transport, type MicroserviceOptions } from "@nestjs/microservices";
import { AppModule } from "./app.module";

const app = await NestFactory.createMicroservice<MicroserviceOptions>(AppModule, {
    transport: Transport.KAFKA,
    options: { client: { brokers: ["localhost:9092"] }, consumer: { groupId: "billing" } },
});
app.enableShutdownHooks(); // SIGTERM -> onApplicationShutdown -> engine.stop()
await app.listen();
