# Webhook receiver (Fastify)

Verifies an HMAC-SHA256 signature over the raw body with `timingSafeEqual` before parsing or processing, then maps the result to an HTTP status.

```bash
npm i fastify @meridian/events @meridian/core zod pg
```

Run: `WEBHOOK_SECRET=s npx tsx server.ts`, then `curl -X POST :3000/webhooks/orders -H "x-signature: sha256=$(printf %s "$BODY" | openssl dgst -sha256 -hmac s -hex | cut -d' ' -f2)" -d "$BODY"` with `BODY='{"id":"e1","type":"order.placed","data":{"id":"o1","customerId":"c1","total":9,"version":1}}'` (add `-H 'content-type: application/json'`).

| `status`                                                         | HTTP                      | Sender behaviour |
| :--------------------------------------------------------------- | :------------------------ | :--------------- |
| bad / missing signature                                          | 401                       | stop             |
| invalid JSON, or missing `id` / `type`                           | 400                       | stop             |
| `rejected` (malformed envelope, non-retryable)                   | 400                       | stop             |
| `applied`, `duplicate`, `stale_ignored`, `ignored`, `tombstoned` | 200                       | done             |
| `deferred`, `dead_lettered`                                      | 202 (stored, not applied) | done             |
| `retryable_error`                                                | 503 + `Retry-After`       | retries later    |

Notes: the sender's event id must be stable across its retries (it is the dedup key). If your sender reports an attempt counter, pass it as `{ attempt }`.
