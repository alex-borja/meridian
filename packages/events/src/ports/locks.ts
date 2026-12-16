/**
 * Transaction-scoped entity locks (Postgres: `pg_advisory_xact_lock(hashtextextended(key, 0))`).
 * Implementations MUST sort lexicographically + dedupe `keys` before acquiring and
 * hold them until `tx` ends (FR-4). Use `canonicalLockKeys` to build keys.
 */
export interface EntityLockProvider<TTx> {
    lockAll(tx: TTx, keys: readonly string[]): Promise<void>;
}
