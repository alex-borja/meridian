# @meridian/core

Zero-dependency building blocks for Meridian: Standard Schema config loading, `HybridTriggerLoop`, typed errors, `Logger` and `TelemetrySink`. No runtime dependencies and no peers; `zod` (or any Standard Schema library) is yours to bring.

`@meridian/core` is **optional** for `@meridian/events` adopters: use it only if you want these utilities.

## Config

```ts
import { loadConfig, envSource, objectSource, compositeSource } from "@meridian/core";
import { z } from "zod";

const config = await loadConfig({
  source: compositeSource(
    objectSource("defaults", { PORT: "3000" }),
    envSource({ env: process.env, prefix: "APP_" }),
  ),
  schema: z.object({ PORT: z.coerce.number(), APP_TOKEN: z.string().optional() }),
  secrets: ["DATABASE_URL"], // keys matching /secret|password|token|key$/i are always secret
  stripEmptyStrings: false, // default: "" is preserved
});
```

- `env` is an explicit argument; the library never reads `process.env` and never mutates it.
- Output is deep-frozen. Failures throw `ConfigValidationError` whose message and `issues` never contain secret values (`***`).
- `redactConfig(record, secrets?)` masks secrets for logging.

## HybridTriggerLoop

```ts
const loop = new HybridTriggerLoop({
  name: "drainer",
  levelIntervalMs: 5_000, // jittered (+/-20% by default) reconciliation sweep
  run: async (signal) => ({ more: await drainBatch(signal) }), // more:true re-runs immediately
  backoff: { initialMs: 500, maxMs: 30_000, factor: 2 },
});
loop.start(); // runs once immediately
loop.trigger(); // edge: run now, or one coalesced trailing run if a run is in flight
await loop.stop({ drainTimeoutMs: 10_000 }); // aborts the signal, awaits in-flight run; idempotent
```

Runs never overlap. Errors back off exponentially (reset on success); the loop survives `NonRetryableError` too and reports through `onError` / `logger`.

## Errors, logging, telemetry

`MeridianError` (`code`, `cause`) > `RetryableError`, `NonRetryableError`, `ConfigValidationError`. `Logger` (`consoleLogger()` writes JSON lines, `noopLogger`) and `TelemetrySink` (`counter`, `histogram`, `noopTelemetry`) are minimal interfaces you adapt to your stack.

License: MIT
