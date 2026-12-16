export type ConfigRecord = Readonly<Record<string, string | undefined>>;

export interface ConfigSource {
    readonly name: string;
    /** Returns a fresh snapshot; must never mutate its backing store. */
    read(): ConfigRecord;
}

export interface EnvSourceOptions {
    /** Explicit environment (pass `process.env`). The library never reads it on its own. */
    readonly env: Readonly<Record<string, string | undefined>>;
    /** Only keys starting with this prefix are exposed. */
    readonly prefix?: string;
    /** Remove `prefix` from exposed keys. Default `true` when `prefix` is set. */
    readonly stripPrefix?: boolean;
}

export function envSource(options: EnvSourceOptions): ConfigSource {
    const { env, prefix = "" } = options;
    const strip = options.stripPrefix ?? true;
    return {
        name: prefix === "" ? "env" : `env(${prefix})`,
        read() {
            const out: Record<string, string | undefined> = {};
            for (const [key, value] of Object.entries(env)) {
                if (!key.startsWith(prefix)) continue;
                const exposed = strip ? key.slice(prefix.length) : key;
                if (exposed === "") continue;
                out[exposed] = value;
            }
            return out;
        },
    };
}

export function objectSource(name: string, record: ConfigRecord): ConfigSource {
    return { name, read: () => ({ ...record }) };
}

/** Merge sources in order; a later source wins unless its value is `undefined`. */
export function compositeSource(...sources: ReadonlyArray<ConfigSource>): ConfigSource {
    return {
        name: `composite(${sources.map((source) => source.name).join(",")})`,
        read() {
            const out: Record<string, string | undefined> = {};
            for (const source of sources) {
                for (const [key, value] of Object.entries(source.read())) {
                    if (value !== undefined || !(key in out)) out[key] = value;
                }
            }
            return out;
        },
    };
}
