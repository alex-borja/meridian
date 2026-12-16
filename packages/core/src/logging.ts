export type LogLevel = "debug" | "info" | "warn" | "error";
export type LogFields = Readonly<Record<string, unknown>>;

export interface Logger {
    debug(message: string, fields?: LogFields): void;
    info(message: string, fields?: LogFields): void;
    warn(message: string, fields?: LogFields): void;
    error(message: string, fields?: LogFields): void;
}

export const noopLogger: Logger = Object.freeze({
    debug: () => undefined,
    info: () => undefined,
    warn: () => undefined,
    error: () => undefined,
});

export interface ConsoleLoggerOptions {
    /** Minimum level emitted. Default `info`. */
    readonly level?: LogLevel;
    /** Line sink. Default: the matching `console` method. */
    readonly write?: (line: string, level: LogLevel) => void;
    readonly now?: () => Date;
}

const RANK: Readonly<Record<LogLevel, number>> = { debug: 10, info: 20, warn: 30, error: 40 };

function replacer(_key: string, value: unknown): unknown {
    if (value instanceof Error) return { name: value.name, message: value.message };
    if (typeof value === "bigint") return value.toString();
    return value;
}

function defaultWrite(line: string, level: LogLevel): void {
    console[level](line);
}

/** Logger that writes one JSON object per line. */
export function consoleLogger(options: ConsoleLoggerOptions = {}): Logger {
    const threshold = RANK[options.level ?? "info"];
    const write = options.write ?? defaultWrite;
    const now = options.now ?? (() => new Date());

    const emit = (level: LogLevel, message: string, fields?: LogFields): void => {
        if (RANK[level] < threshold) return;
        let line: string;
        try {
            line = JSON.stringify(
                { ...fields, level, time: now().toISOString(), message },
                replacer,
            );
        } catch {
            line = JSON.stringify({
                level,
                time: now().toISOString(),
                message,
                fieldsError: "unserialisable",
            });
        }
        write(line, level);
    };

    return {
        debug: (message, fields) => emit("debug", message, fields),
        info: (message, fields) => emit("info", message, fields),
        warn: (message, fields) => emit("warn", message, fields),
        error: (message, fields) => emit("error", message, fields),
    };
}
