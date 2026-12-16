import { MeridianError, type Logger } from "@meridian/core";
import { canonicalLockKeys } from "../keys.js";
import type { EventEnvelope } from "../ports/envelope.js";
import type { EventStorage } from "../ports/storage.js";
import type { SkipStatus } from "../strategies/consistency-strategy.js";
import type { OutboxMessage, OutboxWriter } from "../outbox/writer.js";
import type { StrategyRegistry } from "../strategies/registry.js";
import type { HandlerContext } from "./engine-types.js";
import type { HandlerRegistry } from "./handler-registry.js";

/** Internal control-flow signal thrown by `ctx.deferUntil`; rolls the domain tx back. */
export class DeferSignal extends Error {
    readonly waitingFor: string;
    readonly reason: string;

    constructor(waitingFor: string, reason: string) {
        super(`deferred until ${waitingFor}`);
        this.name = "DeferSignal";
        this.waitingFor = waitingFor;
        this.reason = reason;
    }
}

export type PipelineOutcome =
    | { readonly kind: "applied"; readonly fulfilled: readonly string[] }
    | { readonly kind: "skipped"; readonly status: SkipStatus; readonly reason: string }
    | { readonly kind: "deferred"; readonly waitingFor: string; readonly reason: string }
    | { readonly kind: "unknown_type" }
    | { readonly kind: "failed"; readonly error: unknown };

export interface PipelineDeps<TTx> {
    readonly consumerId: string;
    readonly storage: EventStorage<TTx>;
    readonly handlers: HandlerRegistry<TTx>;
    readonly strategies: StrategyRegistry<TTx>;
    readonly logger: Logger;
    readonly outbox?: OutboxWriter<TTx>;
}

function isMessageList(
    value: OutboxMessage | readonly OutboxMessage[],
): value is readonly OutboxMessage[] {
    return Array.isArray(value);
}

function assertKey(key: string, label: string): void {
    if (typeof key !== "string" || key.length === 0) {
        throw new MeridianError(`${label}: key must be a non-empty string`, {
            code: "INVALID_FULFILLMENT_KEY",
        });
    }
}

/**
 * Strategy-dispatch module. ONE tx: inbox claim -> canonical locks -> evaluate ->
 * handler -> strategy commit -> fulfill. Skips commit (so the inbox claim persists);
 * defers and failures roll back. Never throws.
 */
export class EnvelopePipeline<TTx> {
    readonly #deps: PipelineDeps<TTx>;

    constructor(deps: PipelineDeps<TTx>) {
        this.#deps = deps;
    }

    async execute(envelope: EventEnvelope, attempt: number): Promise<PipelineOutcome> {
        const { consumerId, storage, handlers, strategies, logger, outbox } = this.#deps;
        const registration = handlers.get(envelope.type);
        if (!registration) return { kind: "unknown_type" };
        try {
            const decoded = await registration.decode(envelope);
            const strategy = strategies.strategyFor(decoded.definition.mode);
            return await storage.transactions.withTransaction(
                async (tx): Promise<PipelineOutcome> => {
                    if (!(await storage.inbox.claim(tx, consumerId, envelope.messageId))) {
                        return {
                            kind: "skipped",
                            status: "duplicate",
                            reason: "message already processed",
                        };
                    }
                    await storage.locks.lockAll(
                        tx,
                        canonicalLockKeys(consumerId, decoded.facts.entityKeys),
                    );
                    const decision = await strategy.evaluate({
                        tx,
                        stores: storage,
                        consumerId,
                        definition: decoded.definition,
                        envelope,
                        payload: decoded.payload,
                        facts: decoded.facts,
                    });
                    if (decision.kind === "skip")
                        return {
                            kind: "skipped",
                            status: decision.status,
                            reason: decision.reason,
                        };
                    if (decision.kind === "defer")
                        throw new DeferSignal(decision.waitingFor, decision.reason);

                    const queued: string[] = [];
                    let requested: DeferSignal | undefined;
                    const ctx: HandlerContext<TTx> = {
                        tx,
                        envelope,
                        messageId: envelope.messageId,
                        attempt,
                        logger,
                        deferUntil(key, reason) {
                            assertKey(key, "deferUntil");
                            requested = new DeferSignal(
                                key,
                                reason ?? `handler deferred until ${key}`,
                            );
                            throw requested;
                        },
                        fulfill(key) {
                            assertKey(key, "fulfill");
                            queued.push(key);
                        },
                        async publish(messages, options) {
                            if (!outbox) {
                                throw new MeridianError(
                                    "ctx.publish requires EventEngineOptions.outbox",
                                    {
                                        code: "OUTBOX_NOT_CONFIGURED",
                                    },
                                );
                            }
                            const list: readonly OutboxMessage[] = isMessageList(messages)
                                ? messages
                                : [messages];
                            return outbox.publishMany(options?.tx ?? tx, list);
                        },
                    };
                    await decoded.run(ctx);
                    // A handler that swallowed its own DeferSignal still defers.
                    if (requested) throw requested;
                    const { fulfill } = await decision.commit();
                    const keys = [...new Set([...fulfill, ...queued])];
                    if (keys.length > 0) await storage.deferrals.fulfill(tx, consumerId, keys);
                    return { kind: "applied", fulfilled: keys };
                },
            );
        } catch (error) {
            if (error instanceof DeferSignal)
                return { kind: "deferred", waitingFor: error.waitingFor, reason: error.reason };
            return { kind: "failed", error };
        }
    }
}
