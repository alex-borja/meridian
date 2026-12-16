import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const pkgDir = process.cwd();
const distDir = path.join(pkgDir, "dist");
const cjsDir = path.join(distDir, "cjs");
const esmDir = path.join(distDir, "esm");
const typesDir = path.join(distDir, "types");

const pkgJson = JSON.parse(fs.readFileSync(path.join(pkgDir, "package.json"), "utf8"));
// Packages may opt out of the CommonJS build with `"meridian": { "formats": ["esm"] }`.
const formats = pkgJson.meridian?.formats ?? ["esm", "cjs"];
const buildCjs = formats.includes("cjs");

fs.rmSync(distDir, { recursive: true, force: true });

function runTsc(args) {
    execFileSync(process.execPath, [requireOrResolveTsc(), ...args], {
        cwd: pkgDir,
        stdio: "inherit",
    });
}

function requireOrResolveTsc() {
    let dir = pkgDir;
    while (true) {
        const candidate = path.join(dir, "node_modules", "typescript", "bin", "tsc");
        if (fs.existsSync(candidate)) return candidate;
        const parent = path.dirname(dir);
        if (parent === dir) break;
        dir = parent;
    }
    throw new Error("Could not locate typescript/bin/tsc from " + pkgDir);
}

if (buildCjs) {
    runTsc([
        "-p",
        "tsconfig.json",
        "--outDir",
        cjsDir,
        "--module",
        "commonjs",
        "--declaration",
        "true",
        "--declarationDir",
        typesDir,
        "--declarationMap",
        "true",
        "--sourceMap",
        "true",
    ]);

    fs.writeFileSync(
        path.join(cjsDir, "package.json"),
        JSON.stringify({ type: "commonjs" }, null, 2) + "\n",
    );
}

runTsc([
    "-p",
    "tsconfig.json",
    "--outDir",
    esmDir,
    "--module",
    "esnext",
    "--moduleResolution",
    "bundler",
    "--declaration",
    String(!buildCjs),
    "--declarationMap",
    String(!buildCjs),
    ...(buildCjs ? [] : ["--declarationDir", typesDir]),
    "--sourceMap",
    "true",
]);

function resolveEsmSpecifier(fromFile, spec) {
    if (!spec.startsWith("./") && !spec.startsWith("../")) return spec;
    if (/\.(?:mjs|cjs|js|json)$/.test(spec)) return spec;
    const baseDir = path.dirname(fromFile);
    const absTarget = path.resolve(baseDir, spec);
    if (fs.existsSync(absTarget + ".js")) {
        return spec + ".js";
    }
    if (fs.existsSync(path.join(absTarget, "index.js"))) {
        return spec.replace(/\/+$/, "") + "/index.js";
    }
    return spec + ".js";
}

function rewriteEsmFile(filePath) {
    const original = fs.readFileSync(filePath, "utf8");
    const rewritten = original
        .replace(
            /(\b(?:from|import)\s*)(["'])(\.\.?\/[^"']+)\2/g,
            (_match, prefix, quote, spec) =>
                `${prefix}${quote}${resolveEsmSpecifier(filePath, spec)}${quote}`,
        )
        .replace(
            /(\bimport\s*\(\s*)(["'])(\.\.?\/[^"']+)\2(\s*\))/g,
            (_match, prefix, quote, spec, suffix) =>
                `${prefix}${quote}${resolveEsmSpecifier(filePath, spec)}${quote}${suffix}`,
        );
    if (rewritten !== original) {
        fs.writeFileSync(filePath, rewritten, "utf8");
    }
}

function walkJs(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            walkJs(full);
        } else if (entry.isFile() && entry.name.endsWith(".js")) {
            rewriteEsmFile(full);
        }
    }
}

walkJs(esmDir);
fs.writeFileSync(
    path.join(esmDir, "package.json"),
    JSON.stringify({ type: "module" }, null, 2) + "\n",
);
