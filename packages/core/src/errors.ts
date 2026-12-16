export interface MeridianErrorOptions {
    readonly code?: string;
    readonly cause?: unknown;
}

/** Base class for every error raised by Meridian packages. */
export class MeridianError extends Error {
    readonly code: string;

    constructor(message: string, options: MeridianErrorOptions = {}) {
        super(message, options.cause === undefined ? undefined : { cause: options.cause });
        this.name = "MeridianError";
        this.code = options.code ?? "MERIDIAN_ERROR";
    }
}

/** Transient failure: the operation may succeed if attempted again. */
export class RetryableError extends MeridianError {
    constructor(message: string, options: MeridianErrorOptions = {}) {
        super(message, { ...options, code: options.code ?? "RETRYABLE" });
        this.name = "RetryableError";
    }
}

/** Permanent failure: retrying cannot help (poison message, invalid input). */
export class NonRetryableError extends MeridianError {
    constructor(message: string, options: MeridianErrorOptions = {}) {
        super(message, { ...options, code: options.code ?? "NON_RETRYABLE" });
        this.name = "NonRetryableError";
    }
}

export interface ConfigIssue {
    readonly key: string;
    readonly message: string;
}

/** Thrown by `loadConfig`. `issues` and `message` never contain secret values. */
export class ConfigValidationError extends MeridianError {
    readonly issues: ReadonlyArray<ConfigIssue>;

    constructor(
        message: string,
        issues: ReadonlyArray<ConfigIssue>,
        options: MeridianErrorOptions = {},
    ) {
        super(message, { ...options, code: options.code ?? "CONFIG_INVALID" });
        this.name = "ConfigValidationError";
        this.issues = Object.freeze(issues.map((issue) => Object.freeze({ ...issue })));
    }
}
