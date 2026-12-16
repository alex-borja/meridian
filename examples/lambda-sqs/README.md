# SQS -> Lambda (partial batch response)

Returns `batchItemFailures` for retryable outcomes so only those messages return to the queue.

```bash
npm i @meridian/events @meridian/core zod pg && npm i -D @types/aws-lambda
```

Setup: enable `FunctionResponseTypes: [ReportBatchItemFailures]` on the event source mapping and configure a redrive policy (DLQ) on the queue. The body is expected to be a JSON `EventEnvelope` (`messageId` falls back to the SQS message id). Lambda: build the engine at module scope and do not call `engine.start()` (the deferral drainer is a long-lived loop). The handler calls `await engine.drainOnce()` at the end of every invocation so due deferrals replay; also invoke it from a schedule so idle queues still drain. Keep the `pg` pool small (`max: 1-2`) per execution environment.

| Outcome                                                                   | Result                                                                            |
| :------------------------------------------------------------------------ | :-------------------------------------------------------------------------------- |
| `applied`, `duplicate`, `deferred`, `dead_lettered`, other final statuses | omitted from `batchItemFailures` (deleted)                                        |
| `retryable_error`                                                         | `batchItemFailures` entry (that record only)                                      |
| missing `type` / message id (poison)                                      | logged + `batchItemFailures` (redrive DLQ after `maxReceiveCount`, never dropped) |
| `rejected` (malformed envelope, non-retryable)                            | logged + `batchItemFailures` (same poison policy: redrive DLQ, never dropped)     |
| unparsable body                                                           | `batchItemFailures` entry (redrive policy -> DLQ)                                 |

`attempt` is `ApproximateReceiveCount`. Records are processed independently: one failure never fails the rest of the batch, and only retryable (or unparsable) records are reported. FIFO queues: after a record fails, later records of the same `MessageGroupId` in the batch are also reported (unprocessed) so a group never overtakes its failed message; other groups continue. Standard queues have no group id, so records are fully independent.
