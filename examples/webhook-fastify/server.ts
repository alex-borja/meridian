import { engine } from "../shared/engine";
import { buildWebhookApp } from "./app";

const app = buildWebhookApp({ engine, secret: process.env.WEBHOOK_SECRET ?? "" });

await engine.start();
await app.listen({ port: 3000, host: "0.0.0.0" });
process.once("SIGTERM", async () => {
    await app.close(); // stop taking requests first, then drain the engine
    await engine.stop();
});
