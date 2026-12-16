/**
 * Comparable producer position of an entity mutation.
 * `version` is a non-negative safe integer (<= Number.MAX_SAFE_INTEGER, i.e. it
 * round-trips through Postgres BIGINT only within 2^53-1). `occurredAtMs` is epoch ms.
 * Ordering rule: when BOTH sides carry `version`, versions decide and `occurredAt`
 * is ignored (clock-skew immune); otherwise when both carry `occurredAtMs` it decides;
 * otherwise the positions are incomparable.
 */
export interface EntityPosition {
    readonly version?: number;
    readonly occurredAtMs?: number;
    /** Message that produced this position (diagnostics only, never used for ordering). */
    readonly messageId: string;
}

export interface WatermarkRef {
    readonly consumerId: string;
    /** `${entityType}:${entityId}` (see `entityKey`). */
    readonly entityKey: string;
    readonly aspect: string;
}

/** Highest applied position per (consumer, entity, aspect). Callers hold the entity lock. */
export interface WatermarkStore<TTx> {
    get(tx: TTx, ref: WatermarkRef): Promise<EntityPosition | undefined>;
    /** Upserts the watermark (no comparison; strategies decide monotonicity). */
    put(tx: TTx, ref: WatermarkRef, position: EntityPosition): Promise<void>;
}

/** Delete-wins tombstones per (consumer, entity), aspect-independent. Never auto-pruned. */
export interface TombstoneStore<TTx> {
    get(tx: TTx, consumerId: string, entityKey: string): Promise<EntityPosition | undefined>;
    put(tx: TTx, consumerId: string, entityKey: string, position: EntityPosition): Promise<void>;
}
