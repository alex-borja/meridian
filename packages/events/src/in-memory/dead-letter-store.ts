import { randomUUID } from "node:crypto";
import type {
    DeadLetterPage,
    DeadLetterRecord,
    DeadLetterStore,
    ListDeadLettersInput,
    UpsertDeadLetterInput,
} from "../ports/dead-letters.js";
import { serializeEnvelope } from "./serialize-envelope.js";
import { compositeKey } from "./tx-overlay-map.js";

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

export class InMemoryDeadLetterStore implements DeadLetterStore {
    readonly #records = new Map<string, Mutable<DeadLetterRecord>>();
    readonly #byMessage = new Map<string, string>();
    readonly #now: () => number;

    constructor(now: () => number) {
        this.#now = now;
    }

    async upsert(input: UpsertDeadLetterInput): Promise<DeadLetterRecord> {
        const now = this.#now();
        const messageKey = compositeKey(input.consumerId, input.envelope.messageId);
        const existingId = this.#byMessage.get(messageKey);
        const existing = existingId === undefined ? undefined : this.#records.get(existingId);
        if (existing) {
            existing.occurrences += 1;
            existing.lastSeenAt = now;
            existing.reason = input.reason;
            existing.envelope = serializeEnvelope(input.envelope);
            existing.type = input.envelope.type;
            if (input.error !== undefined) existing.lastError = input.error;
            existing.replayedAt = undefined;
            return snapshot(existing);
        }
        const record: Mutable<DeadLetterRecord> = {
            id: randomUUID(),
            consumerId: input.consumerId,
            messageId: input.envelope.messageId,
            type: input.envelope.type,
            envelope: serializeEnvelope(input.envelope),
            reason: input.reason,
            lastError: input.error,
            occurrences: 1,
            firstSeenAt: now,
            lastSeenAt: now,
            replayedAt: undefined,
        };
        this.#records.set(record.id, record);
        this.#byMessage.set(messageKey, record.id);
        return snapshot(record);
    }

    async get(id: string): Promise<DeadLetterRecord | undefined> {
        const record = this.#records.get(id);
        return record && snapshot(record);
    }

    async list(input: ListDeadLettersInput): Promise<DeadLetterPage> {
        const after = parseCursor(input.cursor);
        const sorted = [...this.#records.values()]
            .filter((r) => r.consumerId === input.consumerId)
            .sort(compareRecords)
            .filter((r) => !after || compareRecords(r, after) > 0);
        const items = sorted.slice(0, Math.max(0, input.limit)).map(snapshot);
        const last = items[items.length - 1];
        return {
            items,
            nextCursor:
                last && sorted.length > items.length ? `${last.firstSeenAt}:${last.id}` : undefined,
        };
    }

    async markReplayed(id: string): Promise<boolean> {
        const record = this.#records.get(id);
        if (!record) return false;
        record.replayedAt = this.#now();
        return true;
    }

    async delete(id: string): Promise<boolean> {
        const record = this.#records.get(id);
        if (!record) return false;
        this.#records.delete(id);
        this.#byMessage.delete(compositeKey(record.consumerId, record.messageId));
        return true;
    }

    all(): DeadLetterRecord[] {
        return [...this.#records.values()].sort(compareRecords).map(snapshot);
    }
}

function compareRecords(
    a: { firstSeenAt: number; id: string },
    b: { firstSeenAt: number; id: string },
): number {
    return a.firstSeenAt - b.firstSeenAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

function parseCursor(cursor: string | undefined): { firstSeenAt: number; id: string } | undefined {
    if (cursor === undefined) return undefined;
    const at = cursor.indexOf(":");
    const firstSeenAt = Number.parseInt(cursor.slice(0, at), 10);
    return at > 0 && Number.isFinite(firstSeenAt)
        ? { firstSeenAt, id: cursor.slice(at + 1) }
        : undefined;
}

function snapshot(record: DeadLetterRecord): DeadLetterRecord {
    return Object.freeze({ ...record });
}
