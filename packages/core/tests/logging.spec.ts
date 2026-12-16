import { describe, expect, it } from "vitest";
import { consoleLogger, noopLogger, noopTelemetry } from "../src/index.js";

describe("logging & telemetry", () => {
    it("consoleLogger emits JSON lines above threshold only", () => {
        const lines: string[] = [];
        const logger = consoleLogger({
            level: "warn",
            write: (line) => lines.push(line),
            now: () => new Date("2026-01-01T00:00:00.000Z"),
        });
        logger.info("skip");
        logger.warn("w", { a: 1, err: new Error("boom") });
        expect(lines).toHaveLength(1);
        expect(JSON.parse(lines[0] ?? "")).toEqual({
            a: 1,
            err: { name: "Error", message: "boom" },
            level: "warn",
            time: "2026-01-01T00:00:00.000Z",
            message: "w",
        });
    });

    it("noop sinks do nothing", () => {
        expect(() => {
            noopLogger.error("x");
            noopTelemetry.counter("c");
            noopTelemetry.histogram("h", 1);
        }).not.toThrow();
    });
});
