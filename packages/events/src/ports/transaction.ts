/**
 * Drives ONE transaction shared by the user handler (`ctx.tx`) and every
 * tx-scoped Meridian store (NFR-1 / invariant 1). Commits when `fn` resolves,
 * rolls back (and rethrows) when it rejects.
 */
export interface TransactionProvider<TTx> {
    withTransaction<T>(fn: (tx: TTx) => Promise<T>): Promise<T>;
}
