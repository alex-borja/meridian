import { createHash } from "node:crypto";
import { MeridianError, noopLogger, type Logger } from "@meridian/core";
import type { WakeListener, WakeNotifier } from "@meridian/events";
import type { ClientBase, Notification, Pool } from "pg";

/** A dedicated LISTEN connection plus how to dispose of it. */
export interface ListenConnection {
    readonly client: ClientBase;
    /** Disposes the connection (destroy, never recycle: it carries LISTEN state). */
    release(): Promise<void>;
}

export interface ReconnectOptions {
    /** First backoff delay. Default 100 ms. */
    readonly initialMs?: number;
    /** Backoff cap. Default 10 000 ms. */
    readonly maxMs?: number;
}

export interface PostgresListenNotifyOptions {
    /** Used for `pg_notify` and, without `connectionFactory`, to check out the LISTEN client. */
    readonly pool?: Pool;
    /** Opens the dedicated LISTEN connection (e.g. a standalone `pg.Client`). */
    readonly connectionFactory?: () => Promise<ListenConnection>;
    readonly logger?: Logger;
    readonly reconnect?: ReconnectOptions;
}

/**
 * Postgres identifiers max out at 63 bytes and Meridian channels contain `:`; every logical
 * channel maps to `meridian_` + first 32 hex chars of sha256(channel).
 */
export function hashChannelName(channel: string): string {
    return `meridian_${createHash("sha256").update(channel).digest("hex").slice(0, 32)}`;
}

interface ChannelEntry {
    readonly channel: string;
    readonly listeners: Set<WakeListener>;
}

/**
 * LISTEN/NOTIFY edge trigger (best effort; the drainer's level sweep covers losses).
 * On connection loss it reconnects with exponential backoff, re-LISTENs every channel and
 * invokes every subscriber once (notifications may have been missed in between).
 */
export class PostgresListenNotifyWakeNotifier implements WakeNotifier {
    readonly #pool: Pool | undefined;
    readonly #connect: () => Promise<ListenConnection>;
    readonly #logger: Logger;
    readonly #initialMs: number;
    readonly #maxMs: number;
    readonly #channels = new Map<string, ChannelEntry>();
    /** LISTEN issued on the CURRENT connection, per hashed channel. */
    #listening = new Map<string, Promise<void>>();
    #conn: ListenConnection | undefined;
    #connecting: Promise<ListenConnection> | undefined;
    #retryTimer: NodeJS.Timeout | undefined;
    #attempt = 0;
    #closed = false;

    constructor(options: PostgresListenNotifyOptions) {
        const { pool, connectionFactory } = options;
        if (!pool && !connectionFactory) {
            throw new MeridianError(
                "PostgresListenNotifyWakeNotifier needs `pool` or `connectionFactory`",
                { code: "CONFIG_INVALID" },
            );
        }
        this.#pool = pool;
        this.#connect =
            connectionFactory ??
            (async () => {
                if (!pool)
                    throw new MeridianError("unreachable: pool missing", {
                        code: "CONFIG_INVALID",
                    });
                const client = await pool.connect();
                return { client, release: async () => client.release(true) };
            });
        this.#logger = options.logger ?? noopLogger;
        this.#initialMs = Math.max(1, options.reconnect?.initialMs ?? 100);
        this.#maxMs = Math.max(this.#initialMs, options.reconnect?.maxMs ?? 10_000);
    }

    async notify(channel: string): Promise<void> {
        if (this.#closed) return;
        const sql = "SELECT pg_notify($1, '')";
        const params = [hashChannelName(channel)];
        if (this.#pool) await this.#pool.query(sql, params);
        else await (await this.#ensureConnected()).client.query(sql, params);
    }

    async subscribe(channel: string, listener: WakeListener): Promise<() => Promise<void>> {
        if (this.#closed)
            throw new MeridianError("WakeNotifier is closed", { code: "NOTIFIER_CLOSED" });
        const hashed = hashChannelName(channel);
        const entry = this.#channels.get(hashed) ?? { channel, listeners: new Set<WakeListener>() };
        entry.listeners.add(listener);
        this.#channels.set(hashed, entry);
        try {
            const conn = await this.#ensureConnected();
            await this.#listen(conn, hashed);
        } catch (error) {
            this.#remove(hashed, listener);
            throw error;
        }
        let active = true;
        return async () => {
            if (!active) return;
            active = false;
            this.#remove(hashed, listener);
        };
    }

    async close(): Promise<void> {
        if (this.#closed) return;
        this.#closed = true;
        if (this.#retryTimer) clearTimeout(this.#retryTimer);
        this.#retryTimer = undefined;
        this.#channels.clear();
        const pending = this.#connecting;
        if (pending) await pending.catch(() => undefined);
        await this.#dispose();
    }

    #remove(hashed: string, listener: WakeListener): void {
        const entry = this.#channels.get(hashed);
        if (!entry) return;
        entry.listeners.delete(listener);
        if (entry.listeners.size > 0) return;
        this.#channels.delete(hashed);
        const conn = this.#conn;
        if (conn && this.#listening.delete(hashed)) {
            // Queued on the same connection, so a later re-LISTEN is ordered after it.
            conn.client.query(`UNLISTEN "${hashed}"`).catch((error: unknown) => {
                this.#logger.debug("meridian notifier: UNLISTEN failed", {
                    channel: entry.channel,
                    error: String(error),
                });
            });
        }
    }

    #listen(conn: ListenConnection, hashed: string): Promise<void> {
        const existing = this.#listening.get(hashed);
        if (existing) return existing;
        const pending = conn.client.query(`LISTEN "${hashed}"`).then(() => undefined);
        this.#listening.set(hashed, pending);
        pending.catch(() => {
            if (this.#listening.get(hashed) === pending) this.#listening.delete(hashed);
        });
        return pending;
    }

    /** Single in-flight connect shared by concurrent callers. */
    #ensureConnected(): Promise<ListenConnection> {
        if (this.#closed)
            return Promise.reject(
                new MeridianError("WakeNotifier is closed", { code: "NOTIFIER_CLOSED" }),
            );
        if (this.#conn) return Promise.resolve(this.#conn);
        this.#connecting ??= this.#open().finally(() => {
            this.#connecting = undefined;
        });
        return this.#connecting;
    }

    async #open(): Promise<ListenConnection> {
        const conn = await this.#connect();
        if (this.#closed) {
            await conn.release().catch(() => undefined);
            throw new MeridianError("WakeNotifier is closed", { code: "NOTIFIER_CLOSED" });
        }
        const onNotification = (message: Notification): void => this.#dispatch(message.channel);
        const onLost = (error?: unknown): void => this.#lost(conn, error);
        conn.client.on("notification", onNotification);
        conn.client.on("error", onLost);
        conn.client.on("end", onLost);
        this.#conn = conn;
        this.#listening = new Map();
        try {
            await Promise.all(
                [...this.#channels.keys()].map((hashed) => this.#listen(conn, hashed)),
            );
        } catch (error) {
            this.#lost(conn, error);
            throw error;
        }
        return conn;
    }

    #dispatch(hashed: string): void {
        const entry = this.#channels.get(hashed);
        if (!entry) return;
        for (const listener of [...entry.listeners]) {
            void (async () => listener(entry.channel))().catch((error: unknown) => {
                this.#logger.warn("meridian notifier: listener failed", {
                    channel: entry.channel,
                    error: String(error),
                });
            });
        }
    }

    #lost(conn: ListenConnection, error: unknown): void {
        if (this.#conn !== conn) return;
        this.#logger.warn("meridian notifier: LISTEN connection lost; reconnecting", {
            error: String(error),
        });
        void this.#dispose();
        this.#scheduleReconnect();
    }

    async #dispose(): Promise<void> {
        const conn = this.#conn;
        this.#conn = undefined;
        this.#listening = new Map();
        if (!conn) return;
        conn.client.removeAllListeners("notification");
        conn.client.removeAllListeners("end");
        conn.client.removeAllListeners("error");
        // A late socket error after release must not crash the process.
        conn.client.on("error", () => undefined);
        await conn.release().catch(() => undefined);
    }

    #scheduleReconnect(): void {
        if (this.#closed || this.#retryTimer || this.#channels.size === 0) return;
        const delay = Math.min(this.#maxMs, this.#initialMs * 2 ** this.#attempt);
        this.#attempt++;
        this.#retryTimer = setTimeout(() => {
            this.#retryTimer = undefined;
            if (this.#closed) return;
            this.#ensureConnected().then(
                () => {
                    this.#attempt = 0;
                    this.#logger.info("meridian notifier: reconnected", {
                        channels: this.#channels.size,
                    });
                    // Edges may have been missed while disconnected: force one level re-check each.
                    for (const hashed of this.#channels.keys()) this.#dispatch(hashed);
                },
                (error: unknown) => {
                    this.#logger.warn("meridian notifier: reconnect failed", {
                        error: String(error),
                        attempt: this.#attempt,
                    });
                    this.#scheduleReconnect();
                },
            );
        }, delay);
        this.#retryTimer.unref();
    }
}
