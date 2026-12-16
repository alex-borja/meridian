import type { EventEnvelope } from "../ports/envelope.js";

/** JSON round-trip, matching what a jsonb column returns (Dates become ISO strings). */
export function serializeEnvelope(envelope: EventEnvelope): EventEnvelope {
    const out: {
        messageId: string;
        type: string;
        payload: unknown;
        occurredAt?: string | number;
        schemaVersion?: number;
        headers?: Readonly<Record<string, string>>;
    } = {
        messageId: envelope.messageId,
        type: envelope.type,
        payload: jsonClone(envelope.payload),
    };
    if (envelope.occurredAt !== undefined) {
        out.occurredAt =
            envelope.occurredAt instanceof Date
                ? envelope.occurredAt.toISOString()
                : envelope.occurredAt;
    }
    if (envelope.schemaVersion !== undefined) out.schemaVersion = envelope.schemaVersion;
    if (envelope.headers !== undefined) out.headers = Object.freeze({ ...envelope.headers });
    return Object.freeze(out);
}

function jsonClone(value: unknown): unknown {
    if (value === undefined) return undefined;
    const parsed: unknown = JSON.parse(JSON.stringify(value));
    return parsed;
}
