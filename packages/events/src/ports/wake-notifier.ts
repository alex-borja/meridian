export type WakeListener = (channel: string) => void | Promise<void>;

/** Edge-trigger wakeups (Postgres LISTEN/NOTIFY). Best effort; level sweeps cover losses. */
export interface WakeNotifier {
    notify(channel: string): Promise<void>;
    /** Resolves an unsubscribe function. */
    subscribe(channel: string, listener: WakeListener): Promise<() => Promise<void>>;
    close(): Promise<void>;
}
