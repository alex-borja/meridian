import type { StandardSchemaV1 } from "@meridian/core";

/** Pass-through Standard Schema (scenarios use trusted fixtures; real apps use zod/valibot/arktype). */
export function accept<T>(): StandardSchemaV1<unknown, T> {
    return {
        "~standard": { version: 1, vendor: "chaos", validate: (value) => ({ value: value as T }) },
    };
}
