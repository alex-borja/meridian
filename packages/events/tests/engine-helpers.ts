import type { StandardSchemaV1 } from "@meridian/core";
import {
    createEventEngine,
    createInMemoryStorage,
    type EventEngine,
    type EventEngineOptions,
    type EventEnvelope,
    type InMemoryStorage,
    type InMemoryTx,
} from "../src/index.js";

/** Schema that accepts objects carrying a string `id`. */
export function objectSchema<T extends { id: string }>(): StandardSchemaV1<unknown, T> {
    return {
        "~standard": {
            version: 1,
            vendor: "test",
            validate: (value) =>
                typeof value === "object" &&
                value !== null &&
                typeof (value as { id?: unknown }).id === "string"
                    ? { value: value as T }
                    : { issues: [{ message: "expected { id: string }", path: [{ key: "id" }] }] },
        },
    };
}

export interface Clock {
    now: () => number;
    advance(ms: number): void;
}

export function clock(start = 1_000_000): Clock {
    let t = start;
    return { now: () => t, advance: (ms) => void (t += ms) };
}

export interface EngineFixture {
    readonly storage: InMemoryStorage;
    readonly engine: EventEngine<InMemoryTx>;
    readonly clock: Clock;
    /** Committed domain rows (written via tx.onCommit). */
    readonly db: Map<string, unknown>;
}

export function fixture(
    overrides: Partial<EventEngineOptions<InMemoryTx>> = {},
    shared?: { storage: InMemoryStorage; clock: Clock },
): EngineFixture {
    const c = shared?.clock ?? clock();
    const storage = shared?.storage ?? createInMemoryStorage({ now: c.now });
    const engine = createEventEngine<InMemoryTx>({
        consumerId: "c1",
        storage,
        now: c.now,
        deferral: { levelIntervalMs: 60_000 },
        ...overrides,
    });
    return { storage, engine, clock: c, db: new Map() };
}

export function env(
    type: string,
    messageId: string,
    payload: unknown,
    extra: Partial<EventEnvelope> = {},
): EventEnvelope {
    return { messageId, type, payload, ...extra };
}

export function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
    let resolve: (value: T) => void = () => undefined;
    const promise = new Promise<T>((r) => {
        resolve = r;
    });
    return { promise, resolve };
}
