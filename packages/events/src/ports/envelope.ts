/** Transport-normalized inbound message. `payload` is the RAW (pre-upcast) body. */
export interface EventEnvelope {
    readonly messageId: string;
    readonly type: string;
    readonly payload: unknown;
    /** Producer timestamp (ISO string, epoch ms, or Date). Used as `state` fallback ordering. */
    readonly occurredAt?: Date | string | number;
    /** Schema version of `payload`; absent means 1. */
    readonly schemaVersion?: number;
    readonly headers?: Readonly<Record<string, string>>;
}

export type DispatchStatus =
    | "applied"
    | "duplicate"
    | "stale_ignored"
    /** Unknown event type dropped under `unknownEventPolicy: "ignore"`; nothing was stored. Ack. */
    | "ignored"
    | "tombstoned"
    | "deferred"
    | "dead_lettered"
    /** Malformed envelope (e.g. missing `messageId`): never stored, redelivery cannot fix it. Ack + alert, or HTTP 400. */
    | "rejected"
    | "retryable_error";

export interface DispatchResult {
    readonly status: DispatchStatus;
    readonly messageId: string;
    readonly type: string;
    readonly reason?: string;
    /** Set when `status === "deferred"` and the event is parked on a key. */
    readonly waitingFor?: string;
    readonly error?: unknown;
}
