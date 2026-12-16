# NestJS + Prisma

DI wiring: one `Engine` provider (Postgres storage over the Prisma bridge), start/stop tied to Nest lifecycle hooks, and an `@EventPattern` handler.

```bash
npm i @nestjs/common @nestjs/core @nestjs/microservices reflect-metadata rxjs \
      @prisma/client @prisma/adapter-pg pg kafkajs @meridian/events @meridian/postgres @meridian/core zod
npx prisma generate
```

First run: `ensureSchema(pool)` from `@meridian/postgres` (or `exportMigrations()` into your migration tool), plus your own `Order` table (`../prisma/schema.prisma`). `ctx.tx` is the Prisma interactive-transaction client, so the `order.upsert` commits atomically with Meridian's inbox and watermark rows.

`type Engine = ReturnType<typeof buildEngine>` keeps `ctx.tx` fully typed without naming Prisma's transaction type. Call `app.enableShutdownHooks()` or `onApplicationShutdown` never fires.

| Outcome                         | Handler             | Transport effect                                                                                                  |
| :------------------------------ | :------------------ | :---------------------------------------------------------------------------------------------------------------- |
| every final status              | returns             | Kafka commits the offset                                                                                          |
| `rejected` (malformed envelope) | logs error, returns | acked, never redelivered                                                                                          |
| `retryable_error`               | throws              | Kafka: offset not committed, redelivered. RMQ transport needs `noAck: false` and a manual `nack` via `RmqContext` |

A payload without `messageId` / `type` is poison: the handler logs and returns (acked) instead of throwing, otherwise the transport would redeliver it forever.

The `@EventPattern` payload is assumed to be the full `EventEnvelope`; if producers publish bare payloads, build the envelope from `KafkaContext` headers as in `../kafkajs`.
