import { ConfigValidationError, type ConfigIssue } from "../errors.js";
import {
    formatIssuePath,
    validateStandard,
    type StandardSchemaV1,
} from "../schema/standard-schema.js";
import type { ConfigRecord, ConfigSource } from "./config-source.js";

export const REDACTED = "***";
const DEFAULT_SECRET_KEY = /secret|password|token|key$/i;

export type SecretSelector = ReadonlyArray<string> | ((key: string) => boolean);

export interface LoadConfigOptions<Output> {
    readonly source: ConfigSource;
    readonly schema: StandardSchemaV1<unknown, Output>;
    /** Extra secret keys (or predicate). Keys matching /secret|password|token|key$/i are always secret. */
    readonly secrets?: SecretSelector;
    /** Drop keys whose value is `""` before validation. Default `false` (empty strings preserved). */
    readonly stripEmptyStrings?: boolean;
}

function secretPredicate(secrets: SecretSelector | undefined): (key: string) => boolean {
    const extra =
        secrets === undefined
            ? () => false
            : typeof secrets === "function"
              ? secrets
              : (key: string) => secrets.includes(key);
    return (key) => DEFAULT_SECRET_KEY.test(key) || extra(key);
}

/** Copy of `record` with secret values replaced by `***`. */
export function redactConfig(
    record: ConfigRecord,
    secrets?: SecretSelector,
): Record<string, string | undefined> {
    const isSecret = secretPredicate(secrets);
    const out: Record<string, string | undefined> = {};
    for (const [key, value] of Object.entries(record)) {
        out[key] = value !== undefined && isSecret(key) ? REDACTED : value;
    }
    return out;
}

function deepFreeze<T>(value: T): T {
    if (
        typeof value !== "object" ||
        value === null ||
        Object.isFrozen(value) ||
        ArrayBuffer.isView(value)
    ) {
        return value;
    }
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
    return value;
}

function scrub(message: string, secretValues: ReadonlyArray<string>): string {
    return secretValues.reduce((text, secret) => text.split(secret).join(REDACTED), message);
}

/** Validate a config source through a Standard Schema; returns deep-frozen output. */
export async function loadConfig<Output>(options: LoadConfigOptions<Output>): Promise<Output> {
    const isSecret = secretPredicate(options.secrets);
    const raw = options.source.read();
    const input: Record<string, string | undefined> = {};
    for (const [key, value] of Object.entries(raw)) {
        if (options.stripEmptyStrings === true && value === "") continue;
        input[key] = value;
    }

    const outcome = await validateStandard(options.schema, input);
    if (outcome.ok) return deepFreeze(outcome.value);

    const secretValues = Object.entries(raw)
        .filter(([key, value]) => value !== undefined && value !== "" && isSecret(key))
        .map(([, value]) => value as string);

    const issues: ConfigIssue[] = outcome.issues.map((issue) => {
        const path = formatIssuePath(issue.path);
        const topKey = path.split(".")[0] ?? "";
        const present = topKey !== "" && raw[topKey] !== undefined;
        const message =
            present && isSecret(topKey)
                ? `invalid value ${REDACTED}`
                : scrub(issue.message, secretValues);
        return { key: path, message };
    });

    const detail = issues.map((issue) =>
        issue.key === "" ? issue.message : `${issue.key}: ${issue.message}`,
    );
    throw new ConfigValidationError(
        `Invalid configuration from ${options.source.name}: ${detail.join("; ")}`,
        issues,
    );
}
