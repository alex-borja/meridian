/**
 * Inline copy of the Standard Schema v1 contract (https://standardschema.dev).
 * Implemented natively by zod >= 3.24, valibot, arktype, etc. Inlined so that
 * `@meridian/core` has zero runtime dependencies and no peer on any validator.
 */

export type StandardSchemaPathSegment = { readonly key: PropertyKey };

export interface StandardSchemaIssue {
    readonly message: string;
    readonly path?: ReadonlyArray<PropertyKey | StandardSchemaPathSegment> | undefined;
}

export interface StandardSchemaSuccess<Output> {
    readonly value: Output;
    readonly issues?: undefined;
}

export interface StandardSchemaFailure {
    readonly issues: ReadonlyArray<StandardSchemaIssue>;
}

export type StandardSchemaResult<Output> = StandardSchemaSuccess<Output> | StandardSchemaFailure;

export interface StandardSchemaProps<Input = unknown, Output = Input> {
    readonly version: 1;
    readonly vendor: string;
    readonly validate: (
        value: unknown,
    ) => StandardSchemaResult<Output> | Promise<StandardSchemaResult<Output>>;
    readonly types?: { readonly input: Input; readonly output: Output } | undefined;
}

export interface StandardSchemaV1<Input = unknown, Output = Input> {
    readonly "~standard": StandardSchemaProps<Input, Output>;
}

export type InferStandardOutput<S extends StandardSchemaV1> = NonNullable<
    S["~standard"]["types"]
>["output"];

export type ValidationOutcome<Output> =
    | { readonly ok: true; readonly value: Output }
    | { readonly ok: false; readonly issues: ReadonlyArray<StandardSchemaIssue> };

/** Run any Standard Schema (sync or async) and normalise the result. */
export async function validateStandard<Output>(
    schema: StandardSchemaV1<unknown, Output>,
    value: unknown,
): Promise<ValidationOutcome<Output>> {
    const result = await schema["~standard"].validate(value);
    if (result.issues !== undefined) {
        return { ok: false, issues: result.issues };
    }
    return { ok: true, value: result.value };
}

/** Render an issue path as a dotted string (`a.b.0`); empty string for root issues. */
export function formatIssuePath(path: StandardSchemaIssue["path"]): string {
    if (path === undefined) return "";
    return path
        .map((segment) => String(typeof segment === "object" ? segment.key : segment))
        .join(".");
}
