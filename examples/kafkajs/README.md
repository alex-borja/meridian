# Kafka (`kafkajs`)

`eachMessage` builds the envelope from headers and calls `engine.process`; a retryable result throws so the offset is not committed.

```bash
npm i kafkajs @meridian/events @meridian/core zod pg
```

Producers should set `message-id` and `type` headers (the fallback id is `topic:partition:offset`, stable on redelivery but not across re-publication).

| Outcome                                          | Action                                                           |
| :----------------------------------------------- | :--------------------------------------------------------------- |
| `rejected` (malformed envelope, never retryable) | log error and return -> offset committed                         |
| every final status                               | return -> offset committed                                       |
| `retryable_error`                                | throw -> kafkajs retries this message with backoff, offset stays |

| missing `type`, invalid JSON (poison) | log and return -> offset committed (skipped) |

Caveats: kafkajs has no delivery counter, so the recipe counts attempts per offset in memory. This counter is **best-effort**: it resets on restart or partition rebalance, so after a reset a poison message gets up to `retry.maxAttempts` more tries. For a durable count, republish failures to a retry topic with an `attempt` header (pass it as `{ attempt }`) or store the count keyed by `topic:partition:offset`; once `retry.maxAttempts` is hit the engine dead-letters and the partition moves on. Throwing blocks the partition until success or dead-letter, which is the point for ordered data. Tune `retry` in `kafka.consumer({ retry })`.
