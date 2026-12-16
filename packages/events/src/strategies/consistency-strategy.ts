import type { AnyEventDefinition, EventFacts } from "../definition/define-event.js";
import type { EventEnvelope } from "../ports/envelope.js";
import type { ConsistencyStores } from "../ports/storage.js";

export interface StrategyInput<TTx> {
    readonly tx: TTx;
    readonly stores: ConsistencyStores<TTx>;
    readonly consumerId: string;
    readonly definition: AnyEventDefinition;
    readonly envelope: EventEnvelope;
    /** Validated (post-upcast) payload. */
    readonly payload: unknown;
    readonly facts: EventFacts;
}

export interface StrategyCommitResult {
    /** Fulfillment keys the engine must pass to `DeferralStore.fulfill` in the same tx. */
    readonly fulfill: readonly string[];
}

export type SkipStatus = "duplicate" | "stale_ignored" | "tombstoned";

export type StrategyDecision =
    /** Run the handler, then `commit()` (same tx, captured from the input) before committing. */
    | { readonly kind: "apply"; commit(): Promise<StrategyCommitResult> }
    | { readonly kind: "skip"; readonly status: SkipStatus; readonly reason: string }
    | { readonly kind: "defer"; readonly waitingFor: string; readonly reason: string };

/**
 * Open/closed extension point. Called by the engine inside ONE tx after the inbox
 * claim and entity locks: claim -> lockAll -> evaluate -> handler -> commit().
 * Built-ins are generic over TTx, so one instance serves every storage.
 */
export interface ConsistencyStrategy<TTx = unknown> {
    evaluate(input: StrategyInput<TTx>): Promise<StrategyDecision>;
}

export const NO_FULFILL: StrategyCommitResult = Object.freeze({ fulfill: Object.freeze([]) });
