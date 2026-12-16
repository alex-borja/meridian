import {
    formatIssuePath,
    MeridianError,
    NonRetryableError,
    RetryableError,
    validateStandard,
} from "@meridian/core";
import type {
    AnyEventDefinition,
    EventDefinition,
    EventFacts,
} from "../definition/define-event.js";
import type { EventEnvelope } from "../ports/envelope.js";
import type { EventHandler, HandlerContext } from "./engine-types.js";

/** Upcast + validated + fact-extracted event, with the typed handler bound to its payload. */
export interface DecodedEvent<TTx> {
    readonly definition: AnyEventDefinition;
    readonly payload: unknown;
    readonly facts: EventFacts;
    run(ctx: HandlerContext<TTx>): Promise<void>;
}

export interface Registration<TTx> {
    readonly definition: AnyEventDefinition;
    /** Upcasts the RAW payload at most once, then validates. Poison input throws `NonRetryableError`. */
    decode(envelope: EventEnvelope): Promise<DecodedEvent<TTx>>;
}

/** Upcast/validation module: owns `type -> registration` and RAW -> typed decoding. */
export class HandlerRegistry<TTx> {
    readonly #byType = new Map<string, Registration<TTx>>();

    register<TType extends string, TPayload>(
        definition: EventDefinition<TType, TPayload>,
        handler: EventHandler<TPayload, TTx>,
    ): void {
        if (typeof handler !== "function") {
            throw new MeridianError(`handle("${definition.type}"): handler must be a function`, {
                code: "INVALID_HANDLER",
            });
        }
        if (this.#byType.has(definition.type)) {
            throw new MeridianError(`A handler for "${definition.type}" is already registered`, {
                code: "DUPLICATE_HANDLER",
            });
        }
        this.#byType.set(definition.type, {
            definition,
            decode: async (envelope) => {
                const payload = await validatePayload(
                    definition,
                    await upcastOnce(definition, envelope),
                );
                return {
                    definition,
                    payload,
                    facts: definition.facts(payload, envelope),
                    run: async (ctx) => {
                        await handler(payload, ctx);
                    },
                };
            },
        });
    }

    get(type: string): Registration<TTx> | undefined {
        return this.#byType.get(type);
    }
}

async function upcastOnce(
    definition: AnyEventDefinition,
    envelope: EventEnvelope,
): Promise<unknown> {
    const target = definition.schemaVersion;
    const from = envelope.schemaVersion ?? 1;
    if (!Number.isSafeInteger(from) || from < 1) {
        throw new NonRetryableError(
            `Event "${definition.type}": invalid schemaVersion ${String(envelope.schemaVersion)}`,
            {
                code: "INVALID_SCHEMA_VERSION",
            },
        );
    }
    if (target === undefined || from === target) return envelope.payload;
    if (from > target) {
        // A newer producer than this consumer: retry after the consumer is deployed.
        throw new RetryableError(
            `Event "${definition.type}" schemaVersion ${from} is newer than supported ${target}`,
            {
                code: "SCHEMA_VERSION_AHEAD",
            },
        );
    }
    if (!definition.hasUpcast) {
        throw new NonRetryableError(
            `Event "${definition.type}" v${from} needs an upcast to v${target}`,
            { code: "UPCAST_MISSING" },
        );
    }
    try {
        return await definition.upcast(envelope.payload, from);
    } catch (error) {
        if (error instanceof RetryableError) throw error;
        throw new NonRetryableError(`Event "${definition.type}": upcast from v${from} failed`, {
            code: "UPCAST_FAILED",
            cause: error,
        });
    }
}

async function validatePayload<TPayload>(
    definition: EventDefinition<string, TPayload>,
    value: unknown,
): Promise<TPayload> {
    const outcome = await validateStandard(definition.schema, value);
    if (outcome.ok) return outcome.value;
    const detail = outcome.issues
        .slice(0, 5)
        .map((issue) => {
            const path = formatIssuePath(issue.path);
            return path ? `${path}: ${issue.message}` : issue.message;
        })
        .join("; ");
    throw new NonRetryableError(`Event "${definition.type}" failed validation: ${detail}`, {
        code: "VALIDATION_FAILED",
    });
}
