import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
    ConfigValidationError,
    compositeSource,
    envSource,
    loadConfig,
    objectSource,
    redactConfig,
    validateStandard,
} from "../src/index.js";

const schema = z.object({
    PORT: z.coerce.number().int(),
    HOST: z.string(),
    NAME: z.string().optional(),
});

describe("config sources", () => {
    it("envSource filters and strips prefix without mutating env", () => {
        const env = { APP_PORT: "80", APP_HOST: "h", OTHER: "x" };
        const snapshot = { ...env };
        expect(envSource({ env, prefix: "APP_" }).read()).toEqual({ PORT: "80", HOST: "h" });
        expect(envSource({ env, prefix: "APP_", stripPrefix: false }).read()).toEqual({
            APP_PORT: "80",
            APP_HOST: "h",
        });
        expect(Object.keys(envSource({ env }).read())).toHaveLength(3);
        expect(env).toEqual(snapshot);
    });

    it("compositeSource: later wins, undefined does not override", () => {
        const source = compositeSource(
            objectSource("a", { X: "1", Y: "1" }),
            objectSource("b", { X: "2", Y: undefined }),
        );
        expect(source.read()).toEqual({ X: "2", Y: "1" });
        expect(source.name).toBe("composite(a,b)");
    });
});

describe("loadConfig", () => {
    it("coerces via zod Standard Schema and deep-freezes output", async () => {
        const nested = z.object({
            LIST: z.array(z.string()).default(["a"]),
            PORT: z.coerce.number(),
        });
        const config = await loadConfig({
            source: objectSource("t", { PORT: "8080" }),
            schema: nested,
        });
        expect(config.PORT).toBe(8080);
        expect(Object.isFrozen(config)).toBe(true);
        expect(Object.isFrozen(config.LIST)).toBe(true);
    });

    it("preserves empty strings unless stripEmptyStrings", async () => {
        const source = objectSource("t", { PORT: "1", HOST: "", NAME: "" });
        const kept = await loadConfig({ source, schema });
        expect(kept.HOST).toBe("");
        expect(kept.NAME).toBe("");
        await expect(
            loadConfig({ source, schema, stripEmptyStrings: true }),
        ).rejects.toBeInstanceOf(ConfigValidationError);
        const stripped = await loadConfig({
            source: objectSource("t", { PORT: "1", HOST: "h", NAME: "" }),
            schema,
            stripEmptyStrings: true,
        });
        expect(stripped.NAME).toBeUndefined();
    });

    it("never mutates the env object", async () => {
        const env = Object.freeze({ PORT: "1", HOST: "h" });
        await loadConfig({ source: envSource({ env }), schema });
        expect(env).toEqual({ PORT: "1", HOST: "h" });
    });

    it("redacts secrets in error message and issues", async () => {
        const strict = z.object({
            DB_PASSWORD: z.string().min(50),
            CUSTOM: z.enum(["a"]),
            PORT: z.coerce.number(),
        });
        const source = objectSource("t", {
            DB_PASSWORD: "hunter2hunter2",
            CUSTOM: "leak-me-please",
            PORT: "x",
        });
        const error = await loadConfig({ source, schema: strict, secrets: ["CUSTOM"] }).catch(
            (e: unknown) => e,
        );
        expect(error).toBeInstanceOf(ConfigValidationError);
        const text = JSON.stringify([
            (error as ConfigValidationError).message,
            (error as ConfigValidationError).issues,
        ]);
        expect(text).not.toContain("hunter2");
        expect(text).not.toContain("leak-me-please");
        expect(text).toContain("***");
        expect(text).toContain("PORT");
    });

    it("scrubs secret values echoed in other issue messages", async () => {
        const custom = {
            "~standard": {
                version: 1 as const,
                vendor: "test",
                validate: () => ({
                    issues: [{ message: "bad value s3cr3tvalue here", path: ["OTHER"] }],
                }),
            },
        };
        const error = await loadConfig({
            source: objectSource("t", { API_TOKEN: "s3cr3tvalue", OTHER: "o" }),
            schema: custom,
        }).catch((e: unknown) => e);
        expect((error as ConfigValidationError).message).not.toContain("s3cr3tvalue");
        expect((error as ConfigValidationError).issues[0]?.message).toBe("bad value *** here");
    });

    it("redactConfig masks default and explicit secrets", () => {
        expect(
            redactConfig(
                { API_KEY: "k", HOST: "h", X: "y", EMPTY: undefined },
                (key) => key === "X",
            ),
        ).toEqual({
            API_KEY: "***",
            HOST: "h",
            X: "***",
            EMPTY: undefined,
        });
    });

    it("validateStandard returns issues for invalid input", async () => {
        const outcome = await validateStandard(z.object({ a: z.string() }), {});
        expect(outcome.ok).toBe(false);
        expect(await validateStandard(z.string(), "ok")).toEqual({ ok: true, value: "ok" });
    });
});
