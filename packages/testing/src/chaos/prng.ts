/** Deterministic 32-bit PRNG (mulberry32): same seed => same stream on every platform. */
export function createRandom(seed: number): () => number {
    let state = seed >>> 0;
    return () => {
        state = (state + 0x6d2b79f5) >>> 0;
        let t = state;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
    };
}

/** splitmix32 step: derives the next run seed so run `i` is reproducible from its own seed. */
export function nextSeed(seed: number): number {
    let z = (seed + 0x9e3779b9) >>> 0;
    z = Math.imul(z ^ (z >>> 16), 0x85ebca6b) >>> 0;
    z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35) >>> 0;
    return (z ^ (z >>> 16)) >>> 0;
}

/** Seed of permutation `index` in exhaustive mode. */
export function permutationSeed(baseSeed: number, index: number): number {
    return nextSeed((baseSeed ^ Math.imul(index + 1, 0x9e3779b1)) >>> 0);
}

export function factorial(n: number): number {
    let result = 1;
    for (let i = 2; i <= n; i++) result *= i;
    return result;
}

/** The `index`-th lexicographic permutation of `[0..n)` (factorial number system). */
export function permutationAt(n: number, index: number): number[] {
    const pool = Array.from({ length: n }, (_, i) => i);
    const order: number[] = [];
    let rest = index;
    for (let size = n; size > 0; size--) {
        const block = factorial(size - 1);
        const pick = Math.floor(rest / block);
        rest %= block;
        order.push(pool.splice(pick, 1)[0] ?? 0);
    }
    return order;
}

/** Fisher-Yates shuffle of `[0..n)` driven by `random`. */
export function shuffledOrder(n: number, random: () => number): number[] {
    const order = Array.from({ length: n }, (_, i) => i);
    for (let i = n - 1; i > 0; i--) {
        const j = Math.floor(random() * (i + 1));
        [order[i], order[j]] = [order[j] ?? 0, order[i] ?? 0];
    }
    return order;
}

/** A fresh seed: `MERIDIAN_CHAOS_SEED` when set, otherwise random. */
export function defaultSeed(): number {
    const fromEnv = globalThis.process?.env?.["MERIDIAN_CHAOS_SEED"];
    if (fromEnv !== undefined && fromEnv !== "") {
        const parsed = Number(fromEnv);
        if (Number.isSafeInteger(parsed)) return parsed >>> 0;
    }
    return Math.floor(Math.random() * 4_294_967_296) >>> 0;
}
