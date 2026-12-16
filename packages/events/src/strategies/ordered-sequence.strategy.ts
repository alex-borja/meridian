import { MeridianError } from "@meridian/core";
import { sequenceKey } from "../keys.js";
import type { StrategyDecision, StrategyInput } from "./consistency-strategy.js";

export interface OrderedSequenceOptions {
    /** First expected sequence number per (entity, aspect). Default 1. */
    readonly startsAt?: number;
}

/**
 * Strict contiguous sequence per (consumer, entity, aspect); the watermark `version`
 * holds the last applied N. N == last+1 applies and fulfills `#seq:<aspect>:<N>`;
 * N <= last => `duplicate` (acked as already applied, even if the payload differs); N > last+1 => defer waiting for `#seq:<aspect>:<N-1>`.
 */
export class OrderedSequenceStrategy {
    readonly #startsAt: number;

    constructor(options: OrderedSequenceOptions = {}) {
        const startsAt = options.startsAt ?? 1;
        if (!Number.isSafeInteger(startsAt) || startsAt < 0) {
            throw new MeridianError(
                "OrderedSequenceStrategy: startsAt must be a non-negative integer",
                {
                    code: "INVALID_STRATEGY_OPTIONS",
                },
            );
        }
        this.#startsAt = startsAt;
    }

    async evaluate<TTx>(input: StrategyInput<TTx>): Promise<StrategyDecision> {
        const { tx, stores, consumerId, facts, envelope, definition } = input;
        const entityKey = facts.entityKeys[0];
        const n = facts.sequence;
        if (entityKey === undefined || n === undefined || facts.entityKeys.length !== 1) {
            throw new MeridianError(
                `Ordered event "${definition.type}" needs exactly one entity and a sequence`,
                {
                    code: "INVALID_EVENT_DEFINITION",
                },
            );
        }
        const ref = { consumerId, entityKey, aspect: facts.aspect };
        const watermark = await stores.watermarks.get(tx, ref);
        const last = watermark?.version ?? this.#startsAt - 1;
        if (n <= last)
            return {
                kind: "skip",
                status: "duplicate",
                reason: `sequence ${n} <= last applied ${last}`,
            };
        if (n > last + 1) {
            return {
                kind: "defer",
                waitingFor: sequenceKey(entityKey, facts.aspect, n - 1),
                reason: `gap: expected ${last + 1}, got ${n}`,
            };
        }
        return {
            kind: "apply",
            commit: async () => {
                await stores.watermarks.put(tx, ref, { version: n, messageId: envelope.messageId });
                return { fulfill: [sequenceKey(entityKey, facts.aspect, n)] };
            },
        };
    }
}
