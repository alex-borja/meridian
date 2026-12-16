import type { SQSBatchResponse, SQSHandler } from "aws-lambda";
import { engine } from "../shared/engine";
import { toEnvelope } from "../shared/envelope";

// Enable `ReportBatchItemFailures` on the event source mapping.
export const handler: SQSHandler = async (event): Promise<SQSBatchResponse> => {
    const batchItemFailures: SQSBatchResponse["batchItemFailures"] = [];
    // FIFO only: once a record of a message group fails, later records of that group must not
    // overtake it. Standard queues have no group id, so every record is independent there.
    const blockedGroups = new Set<string>();

    for (const record of event.Records) {
        const group = record.attributes.MessageGroupId;
        const fail = () => {
            batchItemFailures.push({ itemIdentifier: record.messageId });
            if (group) blockedGroups.add(group);
        };
        if (group && blockedGroups.has(group)) {
            batchItemFailures.push({ itemIdentifier: record.messageId });
            continue;
        }

        let body: Record<string, unknown>;
        try {
            body = JSON.parse(record.body) as Record<string, unknown>;
        } catch {
            fail(); // unparsable body: the redrive policy moves it to the DLQ after maxReceiveCount
            continue;
        }
        const envelope = toEnvelope({
            id: body.messageId ?? record.messageId,
            type: body.type,
            payload: body.payload,
            ...(body.occurredAt === undefined
                ? {}
                : { occurredAt: body.occurredAt as string | number }),
            ...(typeof body.schemaVersion === "number"
                ? { schemaVersion: body.schemaVersion }
                : {}),
        });
        if (!envelope) {
            // Poison (no type): never drop it silently. Like unparsable JSON, report it so the
            // redrive policy parks it in the SQS DLQ after maxReceiveCount.
            console.error("SQS record without type", record.messageId);
            fail();
            continue;
        }

        const result = await engine.process(envelope, {
            attempt: Number(record.attributes.ApproximateReceiveCount),
        });
        if (result.status === "rejected") {
            console.error("rejected", record.messageId, result.reason);
            fail(); // non-retryable, but reported so the redrive DLQ parks it (poison policy)
        }
        if (result.status === "retryable_error") fail();
    }

    // No long-lived drainer in Lambda: replay due deferrals before the environment is frozen.
    try {
        await engine.drainOnce();
    } catch (error) {
        console.error("drainOnce failed", error);
    }
    return { batchItemFailures };
};
