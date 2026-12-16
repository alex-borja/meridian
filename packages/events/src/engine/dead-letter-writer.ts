import type { DeadLetterRecord } from "../ports/dead-letters.js";
import type { EventEnvelope } from "../ports/envelope.js";
import type { EventStorage } from "../ports/storage.js";

/** Rolls back the fencing tx so the inbox claim never persists for a dead letter. */
class RollbackFence extends Error {
    readonly record: DeadLetterRecord;

    constructor(record: DeadLetterRecord) {
        super("dead-letter fence rollback");
        this.record = record;
    }
}

export type DeadLetterWriteResult =
    | { readonly kind: "dead_lettered"; readonly record: DeadLetterRecord }
    /** Another delivery committed this message meanwhile: nothing to dead-letter. */
    | { readonly kind: "duplicate" };

export function describeError(error: unknown): string {
    if (error instanceof Error) return `${error.name}: ${error.message}`;
    return typeof error === "string" ? error : (JSON.stringify(error) ?? String(error));
}

/**
 * DLQ-handling module. The upsert runs inside a tx AFTER an inbox claim (serializing
 * against a concurrent successful delivery of the same message), then that tx is
 * rolled back so the message stays claimable by `replay`. Stores the RAW envelope.
 */
export class DeadLetterWriter<TTx> {
    readonly #consumerId: string;
    readonly #storage: EventStorage<TTx>;

    constructor(consumerId: string, storage: EventStorage<TTx>) {
        this.#consumerId = consumerId;
        this.#storage = storage;
    }

    async write(
        envelope: EventEnvelope,
        reason: string,
        error: unknown,
    ): Promise<DeadLetterWriteResult> {
        const storage = this.#storage;
        try {
            await storage.transactions.withTransaction(async (tx) => {
                if (!(await storage.inbox.claim(tx, this.#consumerId, envelope.messageId))) return;
                const record = await storage.deadLetters.upsert({
                    consumerId: this.#consumerId,
                    envelope,
                    reason,
                    error: describeError(error),
                });
                throw new RollbackFence(record);
            });
        } catch (caught) {
            if (caught instanceof RollbackFence)
                return { kind: "dead_lettered", record: caught.record };
            throw caught;
        }
        return { kind: "duplicate" };
    }
}
