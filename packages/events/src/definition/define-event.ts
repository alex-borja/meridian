import { MeridianError, NonRetryableError, type StandardSchemaV1 } from "@meridian/core";
import { entityKey, sortUniqueKeys, type EntityRef } from "../keys.js";
import type { EventEnvelope } from "../ports/envelope.js";

export type EventMode = "idempotent" | "state" | "ordered";
export type EventOperation = "upsert" | "delete" | "domain";

/** Facts extracted from a validated payload; what strategies consume. */
export interface EventFacts {
    readonly entities: readonly EntityRef[];
    /** Sorted, deduplicated `${type}:${id}` keys. */
    readonly entityKeys: readonly string[];
    readonly aspect: string;
    readonly operation: EventOperation;
    readonly version: number | undefined;
    readonly occurredAtMs: number | undefined;
    readonly sequence: number | undefined;
}

export type UpcastFn = (raw: unknown, fromVersion: number) => unknown;

export interface DefineEventOptions<TType extends string, TPayload> {
    readonly type: TType;
    readonly schema: StandardSchemaV1<unknown, TPayload>;
    readonly mode: EventMode;
    readonly entity?: (payload: TPayload) => EntityRef;
    readonly entities?: (payload: TPayload) => readonly EntityRef[];
    /** Producer version / monotonic counter (non-negative safe integer). */
    readonly version?: (payload: TPayload) => number;
    /** Defaults to `envelope.occurredAt`. */
    readonly occurredAt?: (payload: TPayload) => Date | string | number;
    /** Required for `ordered`: contiguous sequence number. */
    readonly sequence?: (payload: TPayload) => number;
    /** Defaults to "default". Must not contain ':' or '#'. */
    readonly aspect?: string;
    /** Defaults to "upsert". */
    readonly operation?: (payload: TPayload) => EventOperation;
    /** Current schema version (positive integer). Required when `upcast` is given. */
    readonly schemaVersion?: number;
    /** Migrates a raw payload from `fromVersion` to `schemaVersion` (before validation). */
    readonly upcast?: UpcastFn;
}

/** Normalized, frozen event definition. Extractor members are methods (bivariant) so every definition is assignable to `AnyEventDefinition`. */
export interface EventDefinition<TType extends string = string, TPayload = unknown> {
    readonly type: TType;
    readonly mode: EventMode;
    readonly schema: StandardSchemaV1<unknown, TPayload>;
    readonly aspect: string;
    readonly schemaVersion: number | undefined;
    readonly hasUpcast: boolean;
    /** Identity when no upcaster was declared. */
    upcast(raw: unknown, fromVersion: number): Promise<unknown>;
    /** Throws `NonRetryableError` (code `INVALID_EVENT_FACTS`) on bad extractor output (poison). */
    facts(payload: TPayload, envelope: EventEnvelope): EventFacts;
}

export type AnyEventDefinition = EventDefinition<string, unknown>;
export type EventPayloadOf<D> = D extends EventDefinition<string, infer P> ? P : never;

const OPERATIONS: ReadonlySet<string> = new Set<EventOperation>(["upsert", "delete", "domain"]);
const MODES: ReadonlySet<string> = new Set<EventMode>(["idempotent", "state", "ordered"]);

function invalid(type: string, message: string): MeridianError {
    return new MeridianError(`defineEvent("${type}"): ${message}`, {
        code: "INVALID_EVENT_DEFINITION",
    });
}

function badFacts(type: string, message: string, cause?: unknown): NonRetryableError {
    return new NonRetryableError(`Event "${type}": ${message}`, {
        code: "INVALID_EVENT_FACTS",
        cause,
    });
}

export function defineEvent<const TType extends string, TPayload>(
    options: DefineEventOptions<TType, TPayload>,
): EventDefinition<TType, TPayload> {
    const { type, mode, schema } = options;
    if (typeof type !== "string" || type.length === 0)
        throw invalid(String(type), "type must be a non-empty string");
    if (!MODES.has(mode)) throw invalid(type, `unknown mode ${JSON.stringify(mode)}`);
    if (schema === null || typeof schema !== "object" || schema["~standard"]?.version !== 1) {
        throw invalid(type, "schema must implement Standard Schema v1");
    }
    if (options.entity && options.entities)
        throw invalid(type, "declare either entity or entities, not both");
    if (mode === "ordered" && (!options.entity || !options.sequence)) {
        throw invalid(type, 'mode "ordered" requires entity and sequence extractors');
    }
    if (mode === "state" && !options.entity && !options.entities) {
        throw invalid(type, 'mode "state" requires entity or entities');
    }
    const aspect = options.aspect ?? "default";
    if (aspect.length === 0 || /[:#]/.test(aspect))
        throw invalid(type, "aspect must be non-empty without ':' or '#'");
    const { schemaVersion, upcast } = options;
    if (
        schemaVersion !== undefined &&
        (!Number.isSafeInteger(schemaVersion) || schemaVersion < 1)
    ) {
        throw invalid(type, "schemaVersion must be a positive integer");
    }
    if (upcast && schemaVersion === undefined) throw invalid(type, "upcast requires schemaVersion");

    const extract = <T>(label: string, fn: () => T): T => {
        try {
            return fn();
        } catch (error) {
            if (error instanceof MeridianError) throw badFacts(type, error.message, error);
            throw badFacts(type, `${label} extractor threw`, error);
        }
    };
    const safeInt = (label: string, value: number): number => {
        if (!Number.isSafeInteger(value) || value < 0)
            throw badFacts(type, `${label} must be a non-negative safe integer`);
        return value;
    };

    const definition: EventDefinition<TType, TPayload> = {
        type,
        mode,
        schema,
        aspect,
        schemaVersion,
        hasUpcast: upcast !== undefined,
        async upcast(raw, fromVersion) {
            return upcast ? await upcast(raw, fromVersion) : raw;
        },
        facts(payload, envelope) {
            const entities = extract("entity", () =>
                options.entity
                    ? [options.entity(payload)]
                    : options.entities
                      ? [...options.entities(payload)]
                      : [],
            );
            if (options.entities && entities.length === 0)
                throw badFacts(type, "entities resolved to an empty list");
            const keys = extract("entity", () => sortUniqueKeys(entities.map(entityKey)));
            const operation = options.operation
                ? extract("operation", () => options.operation?.(payload))
                : "upsert";
            if (operation === undefined || !OPERATIONS.has(operation)) {
                throw badFacts(type, `invalid operation ${JSON.stringify(operation)}`);
            }
            const version = options.version
                ? safeInt(
                      "version",
                      extract("version", () => options.version?.(payload) ?? -1),
                  )
                : undefined;
            const sequence = options.sequence
                ? safeInt(
                      "sequence",
                      extract("sequence", () => options.sequence?.(payload) ?? -1),
                  )
                : undefined;
            const rawTime = options.occurredAt
                ? extract("occurredAt", () => options.occurredAt?.(payload))
                : envelope.occurredAt;
            return Object.freeze({
                entities: Object.freeze(entities),
                entityKeys: Object.freeze(keys),
                aspect,
                operation,
                version,
                occurredAtMs: rawTime === undefined ? undefined : toEpochMs(type, rawTime),
                sequence,
            });
        },
    };
    return Object.freeze(definition);
}

function toEpochMs(type: string, value: Date | string | number): number {
    const ms =
        value instanceof Date
            ? value.getTime()
            : typeof value === "number"
              ? value
              : Date.parse(value);
    if (!Number.isFinite(ms)) throw badFacts(type, `invalid occurredAt ${JSON.stringify(value)}`);
    return ms;
}
