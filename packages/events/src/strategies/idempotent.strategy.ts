import { NO_FULFILL, type StrategyDecision, type StrategyInput } from "./consistency-strategy.js";

/** Dedup by messageId only (the engine's inbox claim); always applies. */
export class IdempotentStrategy {
    async evaluate<TTx>(_input: StrategyInput<TTx>): Promise<StrategyDecision> {
        return { kind: "apply", commit: async () => NO_FULFILL };
    }
}
