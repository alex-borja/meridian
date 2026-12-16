import { comparePositions, mergePositions } from "../positions.js";
import type { EntityPosition } from "../ports/positions.js";
import {
    NO_FULFILL,
    type SkipStatus,
    type StrategyDecision,
    type StrategyInput,
} from "./consistency-strategy.js";

export interface StateConvergenceOptions {
    /**
     * Allow an upsert/domain strictly NEWER than the tombstone to apply (invariant 2 only
     * blocks <= V). Default `true` (resurrect enabled): after a delete at V, an upsert with a
     * strictly newer position applies and clears the tombstone. Set `false` to make deletes
     * permanent (everything after a tombstone is `tombstoned`).
     */
    readonly resurrect?: boolean;
}

const SEVERITY: Record<SkipStatus, number> = { duplicate: 0, stale_ignored: 1, tombstoned: 2 };

/**
 * Entity convergence. Version-first (occurredAt ignored when both sides have a version),
 * occurredAt fallback, delete-wins on equal positions, tombstone at V blocks upsert/domain <= V.
 * Incomparable vs tombstone => `tombstoned` (never resurrect when unsure); incomparable vs
 * watermark => apply. Multi-entity: every entity must pass; worst skip wins.
 */
export class StateConvergenceStrategy {
    readonly #resurrect: boolean;

    constructor(options: StateConvergenceOptions = {}) {
        this.#resurrect = options.resurrect ?? true;
    }

    async evaluate<TTx>(input: StrategyInput<TTx>): Promise<StrategyDecision> {
        const { tx, stores, consumerId, facts, envelope } = input;
        const incoming: EntityPosition = {
            version: facts.version,
            occurredAtMs: facts.occurredAtMs,
            messageId: envelope.messageId,
        };
        const isDelete = facts.operation === "delete";
        let worst: { status: SkipStatus; reason: string } | undefined;
        const skip = (status: SkipStatus, reason: string): void => {
            if (!worst || SEVERITY[status] > SEVERITY[worst.status]) worst = { status, reason };
        };
        const current: Array<{
            entityKey: string;
            watermark: EntityPosition | undefined;
            tombstone: EntityPosition | undefined;
        }> = [];

        for (const entityKey of facts.entityKeys) {
            const ref = { consumerId, entityKey, aspect: facts.aspect };
            const tombstone = await stores.tombstones.get(tx, consumerId, entityKey);
            const watermark = await stores.watermarks.get(tx, ref);
            current.push({ entityKey, watermark, tombstone });
            if (tombstone) {
                const c = comparePositions(incoming, tombstone);
                if (isDelete) {
                    if (c !== undefined && c <= 0) {
                        skip(
                            "stale_ignored",
                            `${entityKey} already tombstoned at or after this delete`,
                        );
                        continue;
                    }
                } else if (!this.#resurrect || c === undefined || c <= 0) {
                    skip("tombstoned", `${entityKey} tombstoned by ${tombstone.messageId}`);
                    continue;
                }
            }
            if (watermark) {
                const c = comparePositions(incoming, watermark);
                if (c !== undefined && (c < 0 || (c === 0 && !isDelete))) {
                    skip(
                        "stale_ignored",
                        `${entityKey} already at a newer or equal position (${watermark.messageId})`,
                    );
                }
            }
        }
        if (worst) return { kind: "skip", status: worst.status, reason: worst.reason };

        return {
            kind: "apply",
            commit: async () => {
                for (const { entityKey, watermark, tombstone } of current) {
                    await stores.watermarks.put(
                        tx,
                        { consumerId, entityKey, aspect: facts.aspect },
                        mergePositions(watermark, incoming),
                    );
                    if (isDelete)
                        await stores.tombstones.put(
                            tx,
                            consumerId,
                            entityKey,
                            mergePositions(tombstone, incoming),
                        );
                }
                return NO_FULFILL;
            },
        };
    }
}
