import type { StandardSchemaV1 } from "@meridian/core";
import {
    createInMemoryStorage,
    type AnyEventDefinition,
    type ConsistencyStrategy,
    type EventEnvelope,
    type InMemoryStorage,
    type InMemoryTx,
} from "../src/index.js";

export function passthrough<T>(): StandardSchemaV1<unknown, T> {
    return {
        "~standard": { version: 1, vendor: "test", validate: (value) => ({ value: value as T }) },
    };
}

export interface Harness {
    readonly storage: InMemoryStorage;
    /** Runs claim-free evaluate+commit in one tx; returns "applied" | skip status | "defer:<key>". */
    run(
        definition: AnyEventDefinition,
        payload: unknown,
        messageId: string,
        extra?: Partial<EventEnvelope>,
    ): Promise<string>;
    fulfilled: string[];
}

export function harness(strategy: ConsistencyStrategy<InMemoryTx>, consumerId = "c1"): Harness {
    const storage = createInMemoryStorage();
    const fulfilled: string[] = [];
    return {
        storage,
        fulfilled,
        run: (definition, payload, messageId, extra = {}) =>
            storage.transactions.withTransaction(async (tx) => {
                const envelope: EventEnvelope = {
                    messageId,
                    type: definition.type,
                    payload,
                    ...extra,
                };
                const facts = definition.facts(payload, envelope);
                const decision = await strategy.evaluate({
                    tx,
                    stores: storage,
                    consumerId,
                    definition,
                    envelope,
                    payload,
                    facts,
                });
                if (decision.kind === "skip") return decision.status;
                if (decision.kind === "defer") return `defer:${decision.waitingFor}`;
                const { fulfill } = await decision.commit();
                fulfilled.push(...fulfill);
                return "applied";
            }),
    };
}
