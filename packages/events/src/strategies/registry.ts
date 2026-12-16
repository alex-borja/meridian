import type { EventMode } from "../definition/define-event.js";
import type { ConsistencyStrategy } from "./consistency-strategy.js";
import { IdempotentStrategy } from "./idempotent.strategy.js";
import { OrderedSequenceStrategy } from "./ordered-sequence.strategy.js";
import { StateConvergenceStrategy } from "./state-convergence.strategy.js";

export interface StrategyRegistry<TTx> {
    strategyFor(mode: EventMode): ConsistencyStrategy<TTx>;
}

export type StrategyOverrides<TTx> = Partial<Record<EventMode, ConsistencyStrategy<TTx>>>;

export function createStrategyRegistry<TTx>(
    overrides: StrategyOverrides<TTx> = {},
): StrategyRegistry<TTx> {
    const strategies: Record<EventMode, ConsistencyStrategy<TTx>> = {
        idempotent: overrides.idempotent ?? new IdempotentStrategy(),
        state: overrides.state ?? new StateConvergenceStrategy(),
        ordered: overrides.ordered ?? new OrderedSequenceStrategy(),
    };
    return { strategyFor: (mode) => strategies[mode] };
}
