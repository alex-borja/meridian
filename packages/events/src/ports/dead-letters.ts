import type { EventEnvelope } from "./envelope.js";

export interface DeadLetterRecord {
    readonly id: string;
    readonly consumerId: string;
    readonly messageId: string;
    readonly type: string;
    /** RAW envelope (latest occurrence), JSON-serialized. */
    readonly envelope: EventEnvelope;
    readonly reason: string;
    readonly lastError: string | undefined;
    readonly occurrences: number;
    readonly firstSeenAt: number;
    readonly lastSeenAt: number;
    /** Cleared when the message dead-letters again. */
    readonly replayedAt: number | undefined;
}

export interface UpsertDeadLetterInput {
    readonly consumerId: string;
    readonly envelope: EventEnvelope;
    readonly reason: string;
    readonly error?: string;
}

export interface ListDeadLettersInput {
    readonly consumerId: string;
    readonly limit: number;
    readonly cursor?: string;
}

export interface DeadLetterPage {
    readonly items: readonly DeadLetterRecord[];
    /** Opaque; absent when there are no more items. */
    readonly nextCursor: string | undefined;
}

/** Deduplicated DLQ: UNIQUE(consumerId, messageId) with an `occurrences` counter (FR-6). */
export interface DeadLetterStore {
    upsert(input: UpsertDeadLetterInput): Promise<DeadLetterRecord>;
    get(id: string): Promise<DeadLetterRecord | undefined>;
    /** Ordered by (firstSeenAt, id). */
    list(input: ListDeadLettersInput): Promise<DeadLetterPage>;
    markReplayed(id: string): Promise<boolean>;
    delete(id: string): Promise<boolean>;
}
