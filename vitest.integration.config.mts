import { defineConfig } from "vitest/config";
import swc from "unplugin-swc";

export default defineConfig({
    plugins: [swc.vite({ module: { type: "es6" } })],
    test: {
        include: ["tests/integration/**/*.spec.ts"],
        passWithNoTests: true,
        testTimeout: 60_000,
        hookTimeout: 60_000,
        fileParallelism: false,
    },
});
