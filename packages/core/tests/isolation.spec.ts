import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = join(__dirname, "..", "src");

function files(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
        entry.isDirectory()
            ? files(join(dir, entry.name))
            : entry.name.endsWith(".ts")
              ? [join(dir, entry.name)]
              : [],
    );
}

describe("core zero-dependency isolation", () => {
    it("only imports relative paths or node: builtins", () => {
        const specifier = /(?:from|import)\s*\(?\s*["']([^"']+)["']/g;
        const offenders: string[] = [];
        for (const file of files(SRC)) {
            for (const match of readFileSync(file, "utf8").matchAll(specifier)) {
                const target = match[1] ?? "";
                if (
                    !target.startsWith("./") &&
                    !target.startsWith("../") &&
                    !target.startsWith("node:")
                ) {
                    offenders.push(`${file}: ${target}`);
                }
            }
        }
        expect(offenders).toEqual([]);
    });

    it("declares no runtime dependencies or peers", () => {
        const pkg = JSON.parse(readFileSync(join(SRC, "..", "package.json"), "utf8")) as Record<
            string,
            unknown
        >;
        expect(pkg["dependencies"]).toBeUndefined();
        expect(pkg["peerDependencies"]).toBeUndefined();
    });
});
