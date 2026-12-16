/**
 * Converts a snapshot into plain, order-independent JSON data so two snapshots compare by
 * value: object keys sorted, `Map` -> object (string keys) or sorted entry list, `Set` ->
 * sorted array, `Date` -> ISO string, `bigint` -> `"<n>n"`, `undefined` members dropped.
 */
export function canonicalize(value: unknown): unknown {
    if (value === null || typeof value === "string" || typeof value === "boolean") return value;
    if (typeof value === "number") return Number.isFinite(value) ? value : String(value);
    if (typeof value === "bigint") return `${value}n`;
    if (value === undefined || typeof value === "function" || typeof value === "symbol")
        return null;
    if (value instanceof Date) return value.toISOString();
    if (Array.isArray(value)) return value.map(canonicalize);
    if (value instanceof Set) return sortByJson([...value].map(canonicalize));
    if (value instanceof Map) {
        const entries = [...value.entries()];
        if (entries.every(([key]) => typeof key === "string"))
            return canonicalize(Object.fromEntries(entries));
        return sortByJson(entries.map(([k, v]) => [canonicalize(k), canonicalize(v)]));
    }
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
        const member = (value as Record<string, unknown>)[key];
        if (member !== undefined) out[key] = canonicalize(member);
    }
    return out;
}

function sortByJson(items: unknown[]): unknown[] {
    return items
        .map((item) => [JSON.stringify(item), item] as const)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([, item]) => item);
}

export function pretty(value: unknown): string {
    return JSON.stringify(value, null, 2) ?? "undefined";
}

/** Unified-style line diff (`-` expected, `+` actual), unchanged runs collapsed. */
export function lineDiff(expected: string, actual: string, context = 2): string {
    const a = expected.split("\n");
    const b = actual.split("\n");
    if (a.length * b.length > 4_000_000) return `- ${expected}\n+ ${actual}`;
    const lcs: number[][] = Array.from({ length: a.length + 1 }, () =>
        new Array<number>(b.length + 1).fill(0),
    );
    for (let i = a.length - 1; i >= 0; i--) {
        for (let j = b.length - 1; j >= 0; j--) {
            const row = lcs[i] ?? [];
            row[j] =
                a[i] === b[j]
                    ? (lcs[i + 1]?.[j + 1] ?? 0) + 1
                    : Math.max(lcs[i + 1]?.[j] ?? 0, row[j + 1] ?? 0);
        }
    }
    const lines: { tag: " " | "-" | "+"; text: string }[] = [];
    let i = 0;
    let j = 0;
    while (i < a.length || j < b.length) {
        if (i < a.length && j < b.length && a[i] === b[j]) {
            lines.push({ tag: " ", text: a[i++] ?? "" });
            j++;
        } else if (
            j < b.length &&
            (i >= a.length || (lcs[i]?.[j + 1] ?? 0) >= (lcs[i + 1]?.[j] ?? 0))
        ) {
            lines.push({ tag: "+", text: b[j++] ?? "" });
        } else {
            lines.push({ tag: "-", text: a[i++] ?? "" });
        }
    }
    const keep = lines.map((_line, k) =>
        lines.slice(Math.max(0, k - context), k + context + 1).some((near) => near.tag !== " "),
    );
    const out: string[] = [];
    lines.forEach((line, k) => {
        if (keep[k]) out.push(`${line.tag} ${line.text}`);
        else if (keep[k - 1] !== false) out.push("  ...");
    });
    return out.join("\n");
}
