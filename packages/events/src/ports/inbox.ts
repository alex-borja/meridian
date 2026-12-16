/** Per-consumer message deduplication, written inside the domain transaction. */
export interface InboxStore<TTx> {
    /**
     * Claims `messageId` for `consumerId`. Resolves `true` the first time, `false`
     * if already committed. The claim is rolled back with `tx`. A concurrent
     * uncommitted claim of the same id blocks until that tx ends (unique-index semantics).
     */
    claim(tx: TTx, consumerId: string, messageId: string): Promise<boolean>;
}
