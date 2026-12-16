import { describe, expect, it } from "vitest";
import {
    exportMigrations,
    hashChannelName,
    isUuid,
    PostgresListenNotifyWakeNotifier,
    tableNames,
} from "../src/index.js";

describe("@meridian/postgres pure helpers", () => {
    it("validates and quotes schema / table prefix", () => {
        const n = tableNames({ schema: "app", tablePrefix: "mx_" });
        expect(n.table("deferrals")).toBe('"app"."mx_deferrals"');
        expect(tableNames().table("inbox")).toBe('"public"."meridian_inbox"');
        for (const bad of [
            { schema: 'x"; drop' },
            { schema: "Upper" },
            { tablePrefix: "" },
            { tablePrefix: "a-b" },
            { tablePrefix: "x".repeat(41) },
        ]) {
            expect(() => tableNames(bad)).toThrow(/Invalid/);
        }
    });

    it("exports versioned, idempotent migrations bound to the naming options", () => {
        const [first, ...rest] = exportMigrations({ schema: "app" });
        expect(rest.map((m) => [m.version, m.name])).toEqual([[2, "002_outbox"]]);
        expect(first).toMatchObject({ version: 1, name: "001_initial" });
        for (const table of [
            "inbox",
            "watermarks",
            "tombstones",
            "deferrals",
            "fulfillments",
            "dead_letters",
        ]) {
            expect(first?.up).toContain(`CREATE TABLE IF NOT EXISTS "app"."meridian_${table}"`);
        }
        expect(first?.up).toContain("UNIQUE (consumer_id, message_id)");
        expect(first?.up).not.toContain("outbox");
    });

    it("hashes channel names into valid <=63 byte identifiers", () => {
        const hashed = hashChannelName(`meridian_deferrals:${"y".repeat(200)}`);
        expect(hashed).toMatch(/^meridian_[0-9a-f]{32}$/);
        expect(hashChannelName("a")).not.toBe(hashChannelName("b"));
    });

    it("ids are opaque uuids; notifier requires a pool or connectionFactory", () => {
        expect(isUuid("6f1c2a52-6e1b-4d2c-9a43-0e3b9f1d2c11")).toBe(true);
        expect(isUuid("42")).toBe(false);
        expect(() => new PostgresListenNotifyWakeNotifier({})).toThrow(/pool/);
    });
});
