import type { EventEnvelope } from "@meridian/events";

/** Transport-side view of a message: whatever the broker/HTTP layer could extract, unvalidated. */
export interface RawMessage extends Partial<
    Pick<EventEnvelope, "occurredAt" | "schemaVersion" | "headers">
> {
    id: unknown;
    type: unknown;
    payload: unknown;
}

const isNonBlank = (value: unknown): value is string =>
    typeof value === "string" && value.trim() !== "";

/**
 * Maps a transport message to an `EventEnvelope`, or `undefined` when the id or type is missing.
 *
 * Call it BEFORE `engine.process` and treat `undefined` as poison (400 / dead-letter / log and
 * skip). Without this guard `process()` answers `retryable_error` with code `INVALID_ENVELOPE`,
 * which the recipes would redeliver forever: no number of retries can fix a missing id.
 */
export function toEnvelope(raw: RawMessage): EventEnvelope | undefined {
    const { id, type, ...rest } = raw;
    if (!isNonBlank(id) || !isNonBlank(type)) return undefined;
    return { ...rest, messageId: id, type };
}
