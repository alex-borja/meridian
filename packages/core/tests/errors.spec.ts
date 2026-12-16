import { describe, expect, it } from "vitest";
import {
    ConfigValidationError,
    MeridianError,
    NonRetryableError,
    RetryableError,
} from "../src/index.js";

describe("error hierarchy", () => {
    it("sets names, codes and instanceof relations", () => {
        const cause = new Error("root");
        const retryable = new RetryableError("r", { cause });
        const fatal = new NonRetryableError("n");
        const config = new ConfigValidationError("c", [{ key: "A", message: "bad" }]);

        for (const error of [retryable, fatal, config]) {
            expect(error).toBeInstanceOf(MeridianError);
            expect(error).toBeInstanceOf(Error);
        }
        expect(retryable).toBeInstanceOf(RetryableError);
        expect(retryable).not.toBeInstanceOf(NonRetryableError);
        expect([retryable.name, fatal.name, config.name]).toEqual([
            "RetryableError",
            "NonRetryableError",
            "ConfigValidationError",
        ]);
        expect([retryable.code, fatal.code, config.code]).toEqual([
            "RETRYABLE",
            "NON_RETRYABLE",
            "CONFIG_INVALID",
        ]);
        expect(retryable.cause).toBe(cause);
        expect(new MeridianError("x", { code: "CUSTOM" }).code).toBe("CUSTOM");
        expect(Object.isFrozen(config.issues)).toBe(true);
    });
});
