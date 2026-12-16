# Project Configuration

<!-- prettier-ignore -->
> | [🏠️](../README.md) | [03 · Design](README.md) | [Modular Evaluation](modular-design-evaluation.md) | **Project Configuration** |
> |---|---|---|---|

## Workspaces and Build Order

| Item          | Value                                                                                                                        |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Scope         | `@meridian/*` npm-workspaces monorepo v0.3.0, 4 packages (`engines.node >= 20.19.0`)                                         |
| Module format | Dual ESM + CJS builds with strict TypeScript declarations                                                                    |
| Build order   | `core` -> `events` -> `postgres`, `testing`                                                                                  |
| Commands      | `npm run build` · `npm run typecheck` · `npm test` · `npm run test:arch` · `npm run test:chaos` · `npm run test:integration` |

## Package Surface and Peer Dependencies

| Package              | Entry points                             | Peer dependencies (optional)                    |
| -------------------- | ---------------------------------------- | ----------------------------------------------- |
| `@meridian/core`     | `.`                                      | none                                            |
| `@meridian/events`   | `.`, `./ports`, `./outbox`               | none                                            |
| `@meridian/postgres` | `.`, `./prisma`, `./drizzle`, `./kysely` | `pg`, `@prisma/client`, `drizzle-orm`, `kysely` |
| `@meridian/testing`  | `.`                                      | none                                            |

## Engine Options of `createEventEngine`

| Option                                | Default                                                   | Purpose                                                     |
| ------------------------------------- | --------------------------------------------------------- | ----------------------------------------------------------- |
| `consumerId`                          | required                                                  | Scopes inbox, watermarks, locks, deferrals and dead letters |
| `storage`                             | required                                                  | `EventStorage` (in-memory or Postgres)                      |
| `strategies`                          | built-in three                                            | Overrides per consistency mode                              |
| `retry`                               | 5 attempts, backoff 1 s doubling to 60 s                  | Retryable failure budget                                    |
| `deferral`                            | lease 30 s, batch 50, concurrency 4, sweep 5 s, 10 claims | Drainer tuning                                              |
| `unknownEventPolicy`                  | `dead_letter`                                             | Also `retryable_error` or `ignore`                          |
| `outbox`                              | none                                                      | Enables `ctx.publish`                                       |
| `hooks`, `logger`, `telemetry`, `now` | silent / `Date.now`                                       | Observability and testing                                   |
