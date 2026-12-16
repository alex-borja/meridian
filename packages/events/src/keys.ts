import { MeridianError } from "@meridian/core";

export interface EntityRef {
    /** Entity type; must be non-empty and must not contain ':'. */
    readonly type: string;
    readonly id: string | number;
}

/** Lexicographic (UTF-16 code unit) sort + dedupe: the canonical lock acquisition order. */
export function sortUniqueKeys(keys: readonly string[]): string[] {
    return [...new Set(keys)].sort();
}

/** `${type}:${id}` — consumer-independent entity identity. */
export function entityKey(entity: EntityRef): string {
    if (typeof entity.type !== "string" || entity.type.length === 0 || entity.type.includes(":")) {
        throw new MeridianError(
            `Invalid entity type ${JSON.stringify(entity.type)}: non-empty, no ':'`,
            {
                code: "INVALID_ENTITY",
            },
        );
    }
    const id = typeof entity.id === "number" ? String(entity.id) : entity.id;
    if (typeof id !== "string" || id.length === 0) {
        throw new MeridianError(`Invalid id for entity type "${entity.type}"`, {
            code: "INVALID_ENTITY",
        });
    }
    return `${entity.type}:${id}`;
}

/** Canonical FR-4 lock keys `${consumerId}:${type}:${id}`, sorted + deduplicated. */
export function canonicalLockKeys(consumerId: string, entityKeys: readonly string[]): string[] {
    return sortUniqueKeys(entityKeys.map((key) => `${consumerId}:${key}`));
}

/** Ordered-mode fulfillment key: `${entityKey}#seq:${aspect}:${n}` (invariant 4). */
export function sequenceKey(entityKeyValue: string, aspect: string, n: number): string {
    return `${entityKeyValue}#seq:${aspect}:${n}`;
}
