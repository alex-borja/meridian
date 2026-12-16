import type { EntityPosition } from "./ports/positions.js";

/**
 * -1 / 0 / 1 when comparable, `undefined` when not. Version-first: if both carry a
 * version, `occurredAtMs` is ignored (clock-skew immune).
 */
export function comparePositions(a: EntityPosition, b: EntityPosition): -1 | 0 | 1 | undefined {
    if (a.version !== undefined && b.version !== undefined) return sign(a.version - b.version);
    if (a.occurredAtMs !== undefined && b.occurredAtMs !== undefined)
        return sign(a.occurredAtMs - b.occurredAtMs);
    return undefined;
}

/** Field-wise max so a watermark never loses a dimension it already had. */
export function mergePositions(
    current: EntityPosition | undefined,
    next: EntityPosition,
): EntityPosition {
    if (current === undefined) return next;
    return {
        version: maxDefined(current.version, next.version),
        occurredAtMs: maxDefined(current.occurredAtMs, next.occurredAtMs),
        messageId: next.messageId,
    };
}

function sign(n: number): -1 | 0 | 1 {
    return n < 0 ? -1 : n > 0 ? 1 : 0;
}

function maxDefined(a: number | undefined, b: number | undefined): number | undefined {
    if (a === undefined) return b;
    if (b === undefined) return a;
    return Math.max(a, b);
}
