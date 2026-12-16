import { randomUUID } from "node:crypto";
import { MeridianError } from "@meridian/core";
import type { EventEnvelope } from "../ports/envelope.js";
import type { OutboxEntry, OutboxStore } from "../ports/outbox.js";

/** Default outbox stream. */
export const DEFAULT_OUTBOX_STREAM = "default";

/** Logical wake channel of an outbox stream (hashed by the Postgres notifier). */
export function outboxChannel(stream: string): string {
    return `meridian_outbox:${stream}`;
}

/** A message to publish; `messageId` defaults to a random UUID. */
export interface OutboxMessage extends Omit<EventEnvelope, "messageId"> {
    readonly messageId?: string;
    /** Optional broker partition / ordering key. */
    readonly key?: string;
}

export interface OutboxWriterOptions<TTx> {
    readonly store: OutboxStore<TTx>;
    /** Default `"default"`. */
    readonly stream?: string;
    /** Clock (epoch ms). Default `Date.now`. */
    readonly now?: () => number;
    /** Record/message id factory. Default `randomUUID`. */
    readonly idFactory?: () => string;
}

/** Writes outbox records inside the caller's domain transaction. */
export interface OutboxWriter<TTx> {
    readonly stream: string;
    /** Resolves the message id. */
    publish(tx: TTx, message: OutboxMessage): Promise<string>;
    /** ONE batched append; resolves the message ids in input order. */
    publishMany(tx: TTx, messages: readonly OutboxMessage[]): Promise<string[]>;
}

export function assertStream(stream: string): void {
    if (typeof stream !== "string" || stream.length === 0) {
        throw new MeridianError("outbox stream must be a non-empty string", {
            code: "CONFIG_INVALID",
        });
    }
}

function toEntry(message: OutboxMessage, idFactory: () => string): OutboxEntry {
    if (typeof message?.type !== "string" || message.type.length === 0) {
        throw new MeridianError("outbox message type must be a non-empty string", {
            code: "INVALID_OUTBOX_MESSAGE",
        });
    }
    if (
        message.messageId !== undefined &&
        (typeof message.messageId !== "string" || message.messageId.length === 0)
    ) {
        throw new MeridianError("outbox messageId must be a non-empty string", {
            code: "INVALID_OUTBOX_MESSAGE",
        });
    }
    const { key, messageId, ...rest } = message;
    const envelope: EventEnvelope = { ...rest, messageId: messageId ?? idFactory() };
    return key === undefined ? { id: idFactory(), envelope } : { id: idFactory(), envelope, key };
}

export function createOutboxWriter<TTx>(options: OutboxWriterOptions<TTx>): OutboxWriter<TTx> {
    const stream = options.stream ?? DEFAULT_OUTBOX_STREAM;
    assertStream(stream);
    const now = options.now ?? Date.now;
    const idFactory = options.idFactory ?? randomUUID;
    const publishMany = async (tx: TTx, messages: readonly OutboxMessage[]): Promise<string[]> => {
        const entries = messages.map((m) => toEntry(m, idFactory));
        if (entries.length > 0) await options.store.append(tx, stream, entries, now());
        return entries.map((e) => e.envelope.messageId);
    };
    return Object.freeze({
        stream,
        publishMany,
        async publish(tx: TTx, message: OutboxMessage): Promise<string> {
            const entry = toEntry(message, idFactory);
            await options.store.append(tx, stream, [entry], now());
            return entry.envelope.messageId;
        },
    });
}
