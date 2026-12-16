import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(__dirname, "..", "..");
const PKG_DIR = join(ROOT, "packages");
const ALLOWED: Record<string, string[]> = {
    core: [],
    events: ["core"],
    postgres: ["core", "events"],
    testing: ["core", "events"],
};
const NAMES = Object.keys(ALLOWED);
const BANNED_IN_PURE = [
    "pg",
    "prisma",
    "@prisma/*",
    "drizzle-orm",
    "kysely",
    "zod",
    "amqplib",
    "kafkajs",
    "@aws-sdk/*",
    "@nestjs/*",
    "fastify",
    "express",
];
const OPTIONAL_PEER_DIRS: Record<string, string> = {
    "@prisma/client": "prisma",
    "drizzle-orm": "drizzle",
    kysely: "kysely",
};

function walk(dir: string): string[] {
    return readdirSync(dir).flatMap((entry) => {
        const full = join(dir, entry);
        return statSync(full).isDirectory() ? walk(full) : full.endsWith(".ts") ? [full] : [];
    });
}
const sources = (pkg: string) =>
    walk(join(PKG_DIR, pkg, "src")).map((file) => ({
        file,
        rel: relative(ROOT, file),
        text: readFileSync(file, "utf8"),
    }));
const SPEC_RE =
    /(?:^|\n)\s*(?:import|export)\s+(type\s+)?(?:[^"';]*?\sfrom\s+)?["']([^"']+)["']|\bimport\(\s*["']([^"']+)["']\s*\)|\brequire\(\s*["']([^"']+)["']\s*\)/g;
function imports(text: string): { spec: string; typeOnly: boolean }[] {
    return [...text.matchAll(SPEC_RE)].map((m) => ({
        spec: m[2] ?? m[3] ?? m[4] ?? "",
        typeOnly: m[1] !== undefined,
    }));
}
const pkgOf = (spec: string) =>
    spec.startsWith("@") ? spec.split("/").slice(0, 2).join("/") : (spec.split("/")[0] ?? spec);
const matches = (spec: string, pattern: string) =>
    pattern.endsWith("/*")
        ? spec.startsWith(pattern.slice(0, -1))
        : spec === pattern || spec.startsWith(pattern + "/");
const meridianDeps = (pkg: string): string[] => {
    const json = JSON.parse(readFileSync(join(PKG_DIR, pkg, "package.json"), "utf8")) as Record<
        string,
        Record<string, string> | undefined
    >;
    const all = { ...json.dependencies, ...json.peerDependencies, ...json.optionalDependencies };
    return Object.keys(all)
        .filter((d) => d.startsWith("@meridian/"))
        .map((d) => d.slice("@meridian/".length));
};

describe("package layout and DAG", () => {
    it("packages dir contains exactly the four packages", () => {
        expect(readdirSync(PKG_DIR).sort()).toEqual([...NAMES].sort());
    });

    it.each(NAMES)("%s only depends on allowed @meridian packages (manifest + imports)", (pkg) => {
        expect(meridianDeps(pkg).filter((d) => !ALLOWED[pkg]!.includes(d))).toEqual([]);
        const bad = sources(pkg).flatMap((s) =>
            imports(s.text)
                .filter(
                    ({ spec }) =>
                        spec.startsWith("@meridian/") &&
                        !ALLOWED[pkg]!.includes(pkgOf(spec).slice("@meridian/".length)),
                )
                .map(({ spec }) => `${s.rel}: ${spec}`),
        );
        expect(bad).toEqual([]);
    });

    it("graph is acyclic", () => {
        const visiting = new Set<string>();
        const done = new Set<string>();
        const visit = (n: string): void => {
            expect(visiting.has(n), `cycle at ${n}`).toBe(false);
            if (done.has(n)) return;
            visiting.add(n);
            meridianDeps(n).forEach(visit);
            visiting.delete(n);
            done.add(n);
        };
        NAMES.forEach(visit);
    });
});

describe("dependency hygiene", () => {
    it.each(["core", "events"])("%s src has no infrastructure/framework imports", (pkg) => {
        const bad = sources(pkg).flatMap((s) =>
            imports(s.text)
                .filter(({ spec }) => BANNED_IN_PURE.some((p) => matches(spec, p)))
                .map(({ spec }) => `${s.rel}: ${spec}`),
        );
        expect(bad).toEqual([]);
    });

    it("postgres optional peers are imported only as types inside their own subpath dir", () => {
        const bad = sources("postgres").flatMap((s) =>
            imports(s.text).flatMap(({ spec, typeOnly }) => {
                const dir = OPTIONAL_PEER_DIRS[pkgOf(spec)];
                if (dir === undefined) return [];
                const inOwnDir = s.rel
                    .split("\\")
                    .join("/")
                    .startsWith(`packages/postgres/src/${dir}/`);
                return inOwnDir && typeOnly ? [] : [`${s.rel}: ${spec}`];
            }),
        );
        expect(bad).toEqual([]);
    });

    it("postgres root index does not import optional subpath dirs", () => {
        const index = readFileSync(join(PKG_DIR, "postgres", "src", "index.ts"), "utf8");
        const bad = imports(index).filter(({ spec }) =>
            /(^|\/)(prisma|drizzle|kysely)(\/|$)/.test(spec),
        );
        expect(bad).toEqual([]);
    });
});

describe("source guardrails", () => {
    const all = NAMES.flatMap((pkg) => sources(pkg));
    const offenders = (re: RegExp) => all.filter((s) => re.test(s.text)).map((s) => s.rel);

    it("has no any / as never", () => {
        expect(offenders(/:\s*any\b|\bas\s+any\b|<any>|\bas\s+never\b/)).toEqual([]);
    });

    it("has no company or legacy-project names", () => {
        expect(offenders(/funiber|virtual-assignments-reader|\bsdr\b/i)).toEqual([]);
    });
});
