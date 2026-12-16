# RabbitMQ (`amqplib`)

Consumer with `prefetch`, manual ack/nack and a TTL retry queue (no hot requeue loop). Topology is asserted in code: `orders` -> (nack, dead-letter) -> `orders.retry` (5s TTL) -> back to `orders`; `orders.dead` holds poison.

```bash
npm i amqplib @meridian/events @meridian/core zod pg && npm i -D @types/amqplib
```

The producer must set AMQP `message_id` and `type` properties and a JSON body.

| Outcome                                                                       | AMQP                                                   |
| :---------------------------------------------------------------------------- | :----------------------------------------------------- |
| every final status (`applied`, `duplicate`, `deferred`, `dead_lettered`, ...) | `ack`                                                  |
| `retryable_error`                                                             | `nack(msg, false, false)` -> retry queue               |
| `rejected` (malformed envelope, never retryable)                              | copied to `orders.dead`, then `ack` (same poison path) |
| unparsable body, or missing `message_id` / `type` (poison)                    | copied to `orders.dead`, then `ack`                    |

The `x-death` header (count of `rejected` dead-letters from `orders`) feeds `attempt`, so the engine dead-letters after `retry.maxAttempts` (5). Poison is parked in `orders.dead` instead of `nack(requeue=false)` because the main queue's dead-letter route is the retry queue and the message would loop. Shutdown order on SIGTERM: `channel.cancel(consumerTag)` -> `engine.stop()` -> `channel.close()` -> `connection.close()`. Tune the delay with `RETRY_DELAY_MS`.
