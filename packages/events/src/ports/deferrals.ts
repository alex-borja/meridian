import type { EventEnvelope } from "./envelope.js";

export type DeferralState = "PENDING" | "PARKED" | "CLAIMED" | "DEAD";

export interface DeferralRecord {
    /** Opaque string id (UUID); never coerce with Number(). */
    readonly id: string;
    readonly consumerId: string;
    readonly messageId: string;
    readonly type: string;
    /** RAW envelope (pre-upcast), stored JSON-serialized like Postgres jsonb. */
    readonly envelope: EventEnvelope;
    readonly schemaVersion: number | undefined;
    readonly state: DeferralState;
    /** Fulfillment key a PARKED record waits on. */
    readonly waitingFor: string | undefined;
    /** Incremented by every `claim`. `maxAttempts` is enforced by the caller. */
    readonly attempts: number;
    readonly availableAt: number;
    readonly leaseToken: string | undefined;
    readonly leaseExpiresAt: number | undefined;
    readonly reason: string | undefined;
    readonly lastError: string | undefined;
    readonly createdAt: number;
    readonly updatedAt: number;
}

export interface ScheduleDeferralInput {
    readonly consumerId: string;
    readonly envelope: EventEnvelope;
    /** When set the record is PARKED on this key (or PENDING if the key is already fulfilled). */
    readonly waitingFor?: string;
    /** Epoch ms; defaults to now. */
    readonly availableAt?: number;
    readonly reason?: string;
    /**
     * Replay semantics for an already-DEAD record. Default `false`: an existing record of
     * ANY state (incl. DEAD) is returned untouched with `created: false` (idempotent).
     * When `true` AND the existing record is DEAD it is atomically RESET and re-parked:
     * `attempts = 0`, `state` = PARKED/PENDING exactly as for a new record (from
     * `waitingFor` + fulfilled check), `waitingFor`, `availableAt`, `reason`, `envelope`
     * taken from this input, `leaseToken`/`leaseExpiresAt`/`lastError` cleared. Records in
     * any other state are never touched, even with `true`. Returns `created: false`.
     * Postgres: `INSERT ... ON CONFLICT (consumer_id, message_id) DO UPDATE SET ... WHERE
     * deferrals.state = 'DEAD'` (fall back to a SELECT when no row is returned).
     */
    readonly reviveDead?: boolean;
}

export interface ScheduleDeferralResult {
    readonly record: DeferralRecord;
    /** False when a record for (consumerId, messageId) already existed (idempotent). */
    readonly created: boolean;
}

export interface ClaimDeferralsInput {
    readonly consumerId: string;
    readonly limit: number;
    readonly leaseMs: number;
    /** Epoch ms used for availability + lease-expiry checks. */
    readonly now: number;
}

export interface RescheduleDeferralInput {
    readonly availableAt: number;
    readonly error?: string;
    /** Re-park on this key instead of returning to PENDING. */
    readonly waitingFor?: string;
}

/**
 * Durable deferral queue. Record mutations run in their OWN transactions (a deferral
 * is persisted after the domain tx rolled back); only `fulfill` joins the domain tx so
 * the wake-up is atomic with the commit that satisfies it.
 * Lease-fenced methods return `true` only if a row was affected (state CLAIMED and
 * matching `leaseToken`); a stale token returns `false`.
 */
export interface DeferralStore<TTx> {
    /** Idempotent per (consumerId, messageId); see `ScheduleDeferralInput.reviveDead` for DEAD handling. */
    schedule(input: ScheduleDeferralInput): Promise<ScheduleDeferralResult>;
    /**
     * Records `keys` as fulfilled for `consumerId` inside `tx` and moves PARKED records
     * waiting on them to PENDING (available now). Idempotent. Resolves the woken count
     * (as visible to `tx`; the effect is only durable on commit).
     */
    fulfill(tx: TTx, consumerId: string, keys: readonly string[]): Promise<number>;
    isFulfilled(consumerId: string, key: string): Promise<boolean>;
    /**
     * REQUIRED level sweep, in ONE atomic step (Postgres: single CTE with `FOR UPDATE SKIP
     * LOCKED`): claims, oldest first and at most `limit`, PENDING records with availableAt <= now,
     * CLAIMED records with an expired lease, and PARKED records whose `waitingFor` key is already
     * recorded as fulfilled (effective `availableAt = min(availableAt, now)`). The last case closes
     * the crash window between `schedule()` and the post-schedule re-check (a fulfillment that
     * committed without waking the record). Fulfilled PARKED records beyond `limit` are left for
     * the next batch (the drainer loops while a batch is full); implementations MUST NOT touch rows
     * outside the SKIP LOCKED candidate set, so concurrent replicas never block or deadlock.
     * Increments `attempts`. DEAD records are never claimed.
     */
    claim(input: ClaimDeferralsInput): Promise<readonly DeferralRecord[]>;
    /** Removes the record (processed). */
    complete(id: string, leaseToken: string): Promise<boolean>;
    reschedule(id: string, leaseToken: string, input: RescheduleDeferralInput): Promise<boolean>;
    dead(id: string, leaseToken: string, error: string): Promise<boolean>;
    get(id: string): Promise<DeferralRecord | undefined>;
}
