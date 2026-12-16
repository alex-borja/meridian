import { MeridianError } from "@meridian/core";
import type { DeadLetterStore } from "../ports/dead-letters.js";
import type { DispatchResult, DispatchStatus } from "../ports/envelope.js";
import type { DeadLetterApi, ReplayBatchInput, ReplayBatchItem } from "./engine-types.js";
import type { InboundDispatcher } from "./inbound-dispatcher.js";

const REPLAYED: ReadonlySet<DispatchStatus> = new Set<DispatchStatus>([
    "applied",
    "duplicate",
    "stale_ignored",
    "ignored",
    "tombstoned",
    "deferred",
]);

/** DLQ operations scoped to one consumer. Replay bypasses nothing: upcast + validate + strategy + handler. */
export function createDeadLetterApi<TTx>(
    consumerId: string,
    store: DeadLetterStore,
    dispatcher: InboundDispatcher<TTx>,
): DeadLetterApi {
    const own = async (id: string) => {
        const record = await store.get(id);
        return record && record.consumerId === consumerId ? record : undefined;
    };
    const replay = async (id: string): Promise<DispatchResult> => {
        const record = await own(id);
        if (!record)
            throw new MeridianError(`Dead letter ${id} not found for consumer "${consumerId}"`, {
                code: "DEAD_LETTER_NOT_FOUND",
            });
        // RAW envelope: the pipeline upcasts exactly once. Replays never re-exhaust; failures stay retryable.
        const result = await dispatcher.dispatch({
            envelope: record.envelope,
            attempt: 1,
            exhausted: false,
            source: "replay",
        });
        if (REPLAYED.has(result.status)) await store.markReplayed(id);
        return result;
    };
    return {
        list: (input = {}) =>
            store.list({
                consumerId,
                limit: input.limit ?? 50,
                ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
            }),
        get: own,
        replay,
        async replayBatch(input: ReplayBatchInput = {}): Promise<ReplayBatchItem[]> {
            let ids: readonly string[];
            if (input.ids) {
                ids = input.ids;
            } else {
                const page = await store.list({ consumerId, limit: input.limit ?? 50 });
                ids = page.items
                    .filter((item) => item.replayedAt === undefined)
                    .map((item) => item.id);
            }
            const items: ReplayBatchItem[] = [];
            for (const id of ids) {
                try {
                    items.push({ id, result: await replay(id) });
                } catch (error) {
                    items.push({
                        id,
                        result: {
                            status: "retryable_error",
                            messageId: "",
                            type: "",
                            reason: "replay failed",
                            error,
                        },
                    });
                }
            }
            return items;
        },
        delete: async (id) => ((await own(id)) ? store.delete(id) : false),
    };
}
