import type { EventEnvelope } from "./envelope.js";

/** One message appended to the outbox inside the producer's domain transaction. */
export interface OutboxEntry {
    /** Store-level record id (UUID). */
    readonly id: string;
    /** Envelope handed verbatim to `deliverBatch`. */
    readonly envelope: EventEnvelope;
    /** Optional broker partition / ordering key. */
    readonly key?: string;
}

export type OutboxState = "PENDING" | "CLAIMED" | "DELIVERED" | "DEAD";

/** A claimed outbox record. `attempts` counts claims, this one included. */
export interface OutboxRecord {
    readonly id: string;
    readonly stream: string;
    readonly envelope: EventEnvelope;
    readonly key?: string;
    readonly attempts: number;
    readonly createdAt: number;
    readonly availableAt: number;
    readonly leaseToken: string;
    readonly lastError?: string;
}

export interface ClaimOutboxInput {
    readonly stream: string;
    readonly limit: number;
    readonly leaseMs: number;
    /** Epoch ms. */
    readonly now: number;
}

/** Lease-fenced settlement of one claimed record. */
export type OutboxSettlement =
    | { readonly id: string; readonly leaseToken: string; readonly outcome: "delivered" }
    | {
          readonly id: string;
          readonly leaseToken: string;
          readonly outcome: "retry";
          readonly availableAt: number;
          readonly error?: string;
      }
    | {
          readonly id: string;
          readonly leaseToken: string;
          readonly outcome: "dead";
          readonly error: string;
      };

/**
 * Producer-side transactional outbox (FR-7). Only services that publish need it.
 * - `append` runs inside the domain `tx` (one batched statement) and is a no-op for a
 *   `(stream, envelope.messageId)` that already exists. Implementations SHOULD emit an edge
 *   wake on `outboxChannel(stream)` that is delivered only once `tx` commits
 *   (Postgres: `pg_notify` inside the tx).
 * - `claim` is ONE atomic `FOR UPDATE SKIP LOCKED` step: PENDING records due at `now` plus
 *   CLAIMED records whose lease expired, oldest first; increments `attempts`.
 * - `settle` applies a batch of settlements; stale lease tokens are ignored (fenced).
 */
export interface OutboxStore<TTx> {
    append(tx: TTx, stream: string, entries: readonly OutboxEntry[], now: number): Promise<number>;
    claim(input: ClaimOutboxInput): Promise<readonly OutboxRecord[]>;
    /** Resolves the number of settlements applied. */
    settle(settlements: readonly OutboxSettlement[], now: number): Promise<number>;
}
