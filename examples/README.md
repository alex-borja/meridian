# Meridian recipes

Short, copy-pasteable transport recipes. Meridian is transport-agnostic: every recipe turns a message into an `EventEnvelope`, calls `engine.process(envelope)` (it never throws) and maps the `DispatchResult.status` back to the transport's ack/nack.

| Recipe                              | Transport              | Retryable outcome becomes                    |
| :---------------------------------- | :--------------------- | :------------------------------------------- |
| [webhook-fastify](webhook-fastify/) | HTTP webhook + HMAC    | `503` + `Retry-After` (sender retries)       |
| [lambda-sqs](lambda-sqs/)           | SQS -> Lambda batch    | `batchItemFailures` entry                    |
| [kafkajs](kafkajs/)                 | Kafka (`eachMessage`)  | throw -> offset not committed                |
| [rabbitmq](rabbitmq/)               | `amqplib` consumer     | `nack(msg, false, false)` -> TTL retry queue |
| [resilientmq](resilientmq/)         | `@resilientmq/core`    | throw -> ResilientMQ retry queue             |
| [nestjs-prisma](nestjs-prisma/)     | NestJS + Prisma bridge | throw -> Nest transport redelivers           |

Shared: [`shared/events.ts`](shared/events.ts) (one `order.placed` definition, zod schema) and [`shared/engine.ts`](shared/engine.ts) (Postgres engine via `DATABASE_URL`: `deferred` and `dead_lettered` are acked, which is only safe because they are persisted) and [`shared/envelope.ts`](shared/envelope.ts) (`toEnvelope`: `undefined` when id/type is missing). `nestjs-prisma` and `resilientmq/pattern2` use Postgres through `@meridian/postgres/prisma`.

Outcome -> ack, identical everywhere: `applied`, `duplicate`, `stale_ignored`, `ignored`, `tombstoned`, `deferred`, `dead_lettered` are final (ack); only `retryable_error` is redelivered. A message with no id or type is poison, not retryable (the engine would answer `retryable_error` / `INVALID_ENVELOPE` forever): every recipe checks it before `process` and rejects, skips or dead-letters it. Pass the broker's delivery count as `engine.process(env, { attempt })` so poison messages dead-letter at `retry.maxAttempts` instead of looping.

## Verifying the recipes

`examples/` is its own npm project (not a workspace); `tsconfig.json` maps `@meridian/*` to `../packages/*/src`.

```bash
cd examples && npm install --no-audit --no-fund
npm i pg   # resolved from the repo root today; install it when you copy a recipe (shared/engine.ts)
npm run typecheck          # prisma generate + tsc --noEmit (also: `npm run typecheck:examples` at the repo root)
```

Run a recipe with any TS runner, e.g. `npx tsx webhook-fastify/server.ts` (the `@meridian/*` imports then need the packages built or a `paths`-aware runner). Recipes are typechecked, not executed in CI.
