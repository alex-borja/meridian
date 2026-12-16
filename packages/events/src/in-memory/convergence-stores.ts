import { sortUniqueKeys } from "../keys.js";
import type { InboxStore } from "../ports/inbox.js";
import type { EntityLockProvider } from "../ports/locks.js";
import type {
    EntityPosition,
    TombstoneStore,
    WatermarkRef,
    WatermarkStore,
} from "../ports/positions.js";
import type { InMemoryTx } from "./transaction.js";
import { compositeKey, TxOverlayMap } from "./tx-overlay-map.js";

export interface InboxRow {
    readonly consumerId: string;
    readonly messageId: string;
}

export class InMemoryInboxStore implements InboxStore<InMemoryTx> {
    readonly rows = new TxOverlayMap<InboxRow>();

    async claim(tx: InMemoryTx, consumerId: string, messageId: string): Promise<boolean> {
        const key = compositeKey(consumerId, messageId);
        // Emulates the unique-index wait: a concurrent uncommitted claim blocks until its tx ends.
        await tx.lock(`\u0000inbox:${key}`);
        if (this.rows.get(tx, key)) return false;
        this.rows.set(tx, key, Object.freeze({ consumerId, messageId }));
        return true;
    }
}

export interface WatermarkRow {
    readonly ref: WatermarkRef;
    readonly position: EntityPosition;
}

export class InMemoryWatermarkStore implements WatermarkStore<InMemoryTx> {
    readonly rows = new TxOverlayMap<WatermarkRow>();

    async get(tx: InMemoryTx, ref: WatermarkRef): Promise<EntityPosition | undefined> {
        return this.rows.get(tx, compositeKey(ref.consumerId, ref.entityKey, ref.aspect))?.position;
    }

    async put(tx: InMemoryTx, ref: WatermarkRef, position: EntityPosition): Promise<void> {
        this.rows.set(tx, compositeKey(ref.consumerId, ref.entityKey, ref.aspect), {
            ref: Object.freeze({
                consumerId: ref.consumerId,
                entityKey: ref.entityKey,
                aspect: ref.aspect,
            }),
            position: freezePosition(position),
        });
    }
}

export interface TombstoneRow {
    readonly consumerId: string;
    readonly entityKey: string;
    readonly position: EntityPosition;
}

export class InMemoryTombstoneStore implements TombstoneStore<InMemoryTx> {
    readonly rows = new TxOverlayMap<TombstoneRow>();

    async get(
        tx: InMemoryTx,
        consumerId: string,
        entityKey: string,
    ): Promise<EntityPosition | undefined> {
        return this.rows.get(tx, compositeKey(consumerId, entityKey))?.position;
    }

    async put(
        tx: InMemoryTx,
        consumerId: string,
        entityKey: string,
        position: EntityPosition,
    ): Promise<void> {
        this.rows.set(tx, compositeKey(consumerId, entityKey), {
            consumerId,
            entityKey,
            position: freezePosition(position),
        });
    }
}

export class InMemoryEntityLockProvider implements EntityLockProvider<InMemoryTx> {
    async lockAll(tx: InMemoryTx, keys: readonly string[]): Promise<void> {
        for (const key of sortUniqueKeys(keys)) await tx.lock(key);
    }
}

function freezePosition(position: EntityPosition): EntityPosition {
    const copy: { version?: number; occurredAtMs?: number; messageId: string } = {
        messageId: position.messageId,
    };
    if (position.version !== undefined) copy.version = position.version;
    if (position.occurredAtMs !== undefined) copy.occurredAtMs = position.occurredAtMs;
    return Object.freeze(copy);
}
