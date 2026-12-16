import { randomUUID } from "node:crypto";
import type {
    ClaimDeferralsInput,
    DeferralRecord,
    DeferralStore,
    RescheduleDeferralInput,
    ScheduleDeferralInput,
    ScheduleDeferralResult,
} from "../ports/deferrals.js";
import { serializeEnvelope } from "./serialize-envelope.js";
import type { InMemoryTx } from "./transaction.js";
import { compositeKey, TxOverlayMap } from "./tx-overlay-map.js";

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

export interface FulfillmentRow {
    readonly consumerId: string;
    readonly key: string;
}

export class InMemoryDeferralStore implements DeferralStore<InMemoryTx> {
    readonly #records = new Map<string, Mutable<DeferralRecord>>();
    readonly #byMessage = new Map<string, string>();
    readonly fulfillments = new TxOverlayMap<FulfillmentRow>();
    readonly #now: () => number;

    constructor(now: () => number) {
        this.#now = now;
    }

    async schedule(input: ScheduleDeferralInput): Promise<ScheduleDeferralResult> {
        const { consumerId, envelope } = input;
        const messageKey = compositeKey(consumerId, envelope.messageId);
        const existingId = this.#byMessage.get(messageKey);
        const existing = existingId === undefined ? undefined : this.#records.get(existingId);
        const now = this.#now();
        const parked =
            input.waitingFor !== undefined && !this.#fulfilled(consumerId, input.waitingFor);
        if (existing) {
            if (input.reviveDead === true && existing.state === "DEAD") {
                existing.envelope = serializeEnvelope(envelope);
                existing.type = envelope.type;
                existing.schemaVersion = envelope.schemaVersion;
                existing.state = parked ? "PARKED" : "PENDING";
                existing.waitingFor = input.waitingFor;
                existing.attempts = 0;
                existing.availableAt = input.availableAt ?? now;
                existing.leaseToken = undefined;
                existing.leaseExpiresAt = undefined;
                existing.reason = input.reason;
                existing.lastError = undefined;
                existing.updatedAt = now;
            }
            return { record: snapshot(existing), created: false };
        }
        const record: Mutable<DeferralRecord> = {
            id: randomUUID(),
            consumerId,
            messageId: envelope.messageId,
            type: envelope.type,
            envelope: serializeEnvelope(envelope),
            schemaVersion: envelope.schemaVersion,
            state: parked ? "PARKED" : "PENDING",
            waitingFor: input.waitingFor,
            attempts: 0,
            availableAt: input.availableAt ?? now,
            leaseToken: undefined,
            leaseExpiresAt: undefined,
            reason: input.reason,
            lastError: undefined,
            createdAt: now,
            updatedAt: now,
        };
        this.#records.set(record.id, record);
        this.#byMessage.set(messageKey, record.id);
        return { record: snapshot(record), created: true };
    }

    async fulfill(tx: InMemoryTx, consumerId: string, keys: readonly string[]): Promise<number> {
        tx.assertOpen();
        const wanted = new Set(keys);
        if (wanted.size === 0) return 0;
        for (const key of wanted)
            this.fulfillments.set(tx, compositeKey(consumerId, key), { consumerId, key });
        tx.onCommit(() => {
            const now = this.#now();
            for (const record of this.#records.values()) {
                if (
                    record.consumerId === consumerId &&
                    record.state === "PARKED" &&
                    wanted.has(record.waitingFor ?? "")
                ) {
                    record.state = "PENDING";
                    record.availableAt = Math.min(record.availableAt, now);
                    record.updatedAt = now;
                }
            }
        });
        let parked = 0;
        for (const record of this.#records.values()) {
            if (
                record.consumerId === consumerId &&
                record.state === "PARKED" &&
                wanted.has(record.waitingFor ?? "")
            )
                parked++;
        }
        return parked;
    }

    async isFulfilled(consumerId: string, key: string): Promise<boolean> {
        return this.#fulfilled(consumerId, key);
    }

    async claim(input: ClaimDeferralsInput): Promise<readonly DeferralRecord[]> {
        const { consumerId, limit, leaseMs, now } = input;
        for (const record of this.#records.values()) {
            if (
                record.consumerId === consumerId &&
                record.state === "PARKED" &&
                record.waitingFor !== undefined &&
                this.#fulfilled(consumerId, record.waitingFor)
            ) {
                record.state = "PENDING";
                record.availableAt = Math.min(record.availableAt, now);
                record.updatedAt = now;
            }
        }
        const due = [...this.#records.values()]
            .filter(
                (r) =>
                    r.consumerId === consumerId &&
                    ((r.state === "PENDING" && r.availableAt <= now) ||
                        (r.state === "CLAIMED" && (r.leaseExpiresAt ?? 0) <= now)),
            )
            .sort(
                (a, b) =>
                    a.availableAt - b.availableAt ||
                    a.createdAt - b.createdAt ||
                    (a.id < b.id ? -1 : 1),
            )
            .slice(0, Math.max(0, limit));
        for (const record of due) {
            record.state = "CLAIMED";
            record.leaseToken = randomUUID();
            record.leaseExpiresAt = now + leaseMs;
            record.attempts += 1;
            record.updatedAt = now;
        }
        return due.map(snapshot);
    }

    async complete(id: string, leaseToken: string): Promise<boolean> {
        const record = this.#leased(id, leaseToken);
        if (!record) return false;
        this.#records.delete(id);
        this.#byMessage.delete(compositeKey(record.consumerId, record.messageId));
        return true;
    }

    async reschedule(
        id: string,
        leaseToken: string,
        input: RescheduleDeferralInput,
    ): Promise<boolean> {
        const record = this.#leased(id, leaseToken);
        if (!record) return false;
        const parked =
            input.waitingFor !== undefined && !this.#fulfilled(record.consumerId, input.waitingFor);
        record.state = parked ? "PARKED" : "PENDING";
        record.waitingFor = input.waitingFor;
        record.availableAt = input.availableAt;
        if (input.error !== undefined) record.lastError = input.error;
        this.#release(record);
        return true;
    }

    async dead(id: string, leaseToken: string, error: string): Promise<boolean> {
        const record = this.#leased(id, leaseToken);
        if (!record) return false;
        record.state = "DEAD";
        record.lastError = error;
        this.#release(record);
        return true;
    }

    async get(id: string): Promise<DeferralRecord | undefined> {
        const record = this.#records.get(id);
        return record && snapshot(record);
    }

    /** All records, oldest first (tests / snapshots). */
    all(): DeferralRecord[] {
        return [...this.#records.values()].sort((a, b) => a.createdAt - b.createdAt).map(snapshot);
    }

    #fulfilled(consumerId: string, key: string): boolean {
        return this.fulfillments.committed.has(compositeKey(consumerId, key));
    }

    #leased(id: string, leaseToken: string): Mutable<DeferralRecord> | undefined {
        const record = this.#records.get(id);
        return record && record.state === "CLAIMED" && record.leaseToken === leaseToken
            ? record
            : undefined;
    }

    #release(record: Mutable<DeferralRecord>): void {
        record.leaseToken = undefined;
        record.leaseExpiresAt = undefined;
        record.updatedAt = this.#now();
    }
}

function snapshot(record: DeferralRecord): DeferralRecord {
    return Object.freeze({ ...record });
}
