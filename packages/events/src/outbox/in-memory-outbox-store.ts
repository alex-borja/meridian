import { randomUUID } from "node:crypto";
import { serializeEnvelope } from "../in-memory/serialize-envelope.js";
import type { InMemoryTx } from "../in-memory/transaction.js";
import type { EventEnvelope } from "../ports/envelope.js";
import type {
    ClaimOutboxInput,
    OutboxEntry,
    OutboxRecord,
    OutboxSettlement,
    OutboxState,
    OutboxStore,
} from "../ports/outbox.js";
import type { WakeNotifier } from "../ports/wake-notifier.js";
import { outboxChannel } from "./writer.js";

/** Snapshot row of the in-memory outbox (tests / assertions). */
export interface InMemoryOutboxRow {
    readonly id: string;
    readonly seq: number;
    readonly stream: string;
    readonly envelope: EventEnvelope;
    readonly key?: string;
    readonly state: OutboxState;
    readonly attempts: number;
    readonly availableAt: number;
    readonly createdAt: number;
    readonly deliveredAt?: number;
    readonly lastError?: string;
}

interface MutableRow {
    id: string;
    seq: number;
    stream: string;
    envelope: EventEnvelope;
    key?: string;
    state: OutboxState;
    attempts: number;
    availableAt: number;
    createdAt: number;
    deliveredAt?: number;
    lastError?: string;
    leaseToken?: string;
    leaseExpiresAt?: number;
}

export interface InMemoryOutboxStoreOptions {
    /** Edge wake on `outboxChannel(stream)` after each committing append (e.g. `storage.notifier`). */
    readonly notifier?: WakeNotifier;
}

export interface InMemoryOutboxStore extends OutboxStore<InMemoryTx> {
    rows(stream?: string): InMemoryOutboxRow[];
}

/** Reference `OutboxStore` for `InMemoryTx`: appends apply (and wake) only on commit. */
export function createInMemoryOutboxStore(
    options: InMemoryOutboxStoreOptions = {},
): InMemoryOutboxStore {
    const byId = new Map<string, MutableRow>();
    const byMessage = new Map<string, MutableRow>();
    let seq = 0;
    const messageKey = (stream: string, messageId: string) => `${stream}\u0000${messageId}`;

    const store: InMemoryOutboxStore = {
        async append(tx, stream, entries: readonly OutboxEntry[], now) {
            tx.assertOpen();
            const staged = entries.map((e) => ({ ...e, envelope: serializeEnvelope(e.envelope) }));
            let fresh = 0;
            const seen = new Set<string>();
            for (const e of staged) {
                const k = messageKey(stream, e.envelope.messageId);
                if (!byMessage.has(k) && !seen.has(k)) fresh += 1;
                seen.add(k);
            }
            tx.onCommit(() => {
                for (const e of staged) {
                    const k = messageKey(stream, e.envelope.messageId);
                    if (byMessage.has(k)) continue;
                    const row: MutableRow = {
                        id: e.id,
                        seq: ++seq,
                        stream,
                        envelope: e.envelope,
                        state: "PENDING",
                        attempts: 0,
                        availableAt: now,
                        createdAt: now,
                        ...(e.key === undefined ? {} : { key: e.key }),
                    };
                    byId.set(row.id, row);
                    byMessage.set(k, row);
                }
                const notifier = options.notifier;
                if (notifier) void notifier.notify(outboxChannel(stream)).catch(() => undefined);
            });
            return fresh;
        },

        async claim({ stream, limit, leaseMs, now }: ClaimOutboxInput) {
            const due = [...byId.values()]
                .filter(
                    (r) =>
                        r.stream === stream &&
                        ((r.state === "PENDING" && r.availableAt <= now) ||
                            (r.state === "CLAIMED" && (r.leaseExpiresAt ?? 0) <= now)),
                )
                .sort((a, b) => a.availableAt - b.availableAt || a.seq - b.seq)
                .slice(0, Math.max(0, Math.trunc(limit)));
            const leaseToken = randomUUID();
            return due.map((r): OutboxRecord => {
                r.state = "CLAIMED";
                r.attempts += 1;
                r.leaseToken = leaseToken;
                r.leaseExpiresAt = now + leaseMs;
                return Object.freeze({
                    id: r.id,
                    stream: r.stream,
                    envelope: r.envelope,
                    attempts: r.attempts,
                    createdAt: r.createdAt,
                    availableAt: r.availableAt,
                    leaseToken,
                    ...(r.key === undefined ? {} : { key: r.key }),
                    ...(r.lastError === undefined ? {} : { lastError: r.lastError }),
                });
            });
        },

        async settle(settlements: readonly OutboxSettlement[], now) {
            let applied = 0;
            for (const s of settlements) {
                const r = byId.get(s.id);
                if (!r || r.state !== "CLAIMED" || r.leaseToken !== s.leaseToken) continue;
                delete r.leaseToken;
                delete r.leaseExpiresAt;
                if (s.outcome === "delivered") {
                    r.state = "DELIVERED";
                    r.deliveredAt = now;
                } else if (s.outcome === "retry") {
                    r.state = "PENDING";
                    r.availableAt = s.availableAt;
                    if (s.error !== undefined) r.lastError = s.error;
                } else {
                    r.state = "DEAD";
                    r.lastError = s.error;
                }
                applied += 1;
            }
            return applied;
        },

        rows(stream) {
            return [...byId.values()]
                .filter((r) => stream === undefined || r.stream === stream)
                .sort((a, b) => a.seq - b.seq)
                .map(({ leaseToken: _t, leaseExpiresAt: _e, ...row }) => Object.freeze({ ...row }));
        },
    };
    return Object.freeze(store);
}
