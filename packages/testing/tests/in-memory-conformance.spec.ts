import { createInMemoryStorage } from "@meridian/events";
import { createInMemoryOutboxStore } from "@meridian/events/outbox";
import { describe, expect, it } from "vitest";
import { runStorageConformanceSuite, storageConformanceCases } from "../src/index.js";

runStorageConformanceSuite(
    ({ clock }) => {
        const storage = createInMemoryStorage({ now: clock.now });
        return { storage, outbox: createInMemoryOutboxStore() };
    },
    { name: "storage conformance: InMemoryStorage", describe, it },
);

describe("storage conformance plumbing", () => {
    it("fails outbox cases when the subject has no outbox, unless { outbox: false }", async () => {
        const factory = () => ({ storage: createInMemoryStorage() });
        const outboxCase = storageConformanceCases(factory).find((c) => c.group === "outbox");
        await expect(outboxCase?.run()).rejects.toMatchObject({ code: "TCK_NO_OUTBOX" });
        expect(
            storageConformanceCases(factory, { outbox: false }).some((c) => c.group === "outbox"),
        ).toBe(false);
    });

    it("throws a clear error without runner globals", () => {
        expect(() =>
            runStorageConformanceSuite(() => ({ storage: createInMemoryStorage() })),
        ).toThrow(/pass \{ describe, it \}/);
    });
});
