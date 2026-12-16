export const VERSION = "0.3.0";

export type * from "./ports/index.js";
export {
    defineEvent,
    type AnyEventDefinition,
    type DefineEventOptions,
    type EventDefinition,
    type EventFacts,
    type EventMode,
    type EventOperation,
    type EventPayloadOf,
    type UpcastFn,
} from "./definition/define-event.js";
export {
    canonicalLockKeys,
    entityKey,
    sequenceKey,
    sortUniqueKeys,
    type EntityRef,
} from "./keys.js";
export { comparePositions, mergePositions } from "./positions.js";
export * from "./strategies/index.js";
export * from "./in-memory/index.js";
export * from "./engine/index.js";
