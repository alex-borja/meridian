import { defineConfig } from "vitest/config";
import swc from "unplugin-swc";

export default defineConfig({
    plugins: [swc.vite({ module: { type: "es6" } })],
    test: {
        include: [
            "packages/*/tests/**/*.spec.ts",
            "tests/architecture/**/*.spec.ts",
            "tests/chaos/**/*.spec.ts",
        ],
        passWithNoTests: true,
        testTimeout: 30_000,
        coverage: {
            provider: "v8",
            include: ["packages/*/src/**/*.ts"],
            exclude: ["**/*.d.ts", "**/index.ts"],
            reporter: ["text-summary", "lcov"],
            reportsDirectory: "coverage",
        },
    },
});
