export interface WalletTotals { received: number; spent: number; returned: number; balance: number }
export function requestWalletTotals(entries: { kind: string; amount: string | number }[]): WalletTotals {
    const cents = { received: 0, spent: 0, returned: 0 };
    for (const entry of entries) {
        const amount = Math.round(Number(entry.amount) * 100);
        if (entry.kind === 'credit') cents.received += amount;
        if (entry.kind === 'debit') cents.spent += amount;
        if (entry.kind === 'reversal') cents.spent -= amount; // a withdrawn expense
        if (entry.kind === 'return') cents.returned += amount;
    }
    return { received: cents.received / 100, spent: cents.spent / 100, returned: cents.returned / 100, balance: (cents.received - cents.spent - cents.returned) / 100 };
}

/** Groups wallet ledger rows by requester_id and computes each user's current wallet totals. */
export function walletTotalsByRequester(
    entries: { requester_id?: string | null; kind: string; amount: string | number }[],
): Record<string, WalletTotals> {
    const grouped = new Map<string, { kind: string; amount: string | number }[]>();
    for (const entry of entries) {
        if (!entry.requester_id) continue;
        const list = grouped.get(entry.requester_id);
        if (list) list.push(entry);
        else grouped.set(entry.requester_id, [entry]);
    }
    const result: Record<string, WalletTotals> = {};
    for (const [requesterId, rows] of grouped.entries()) {
        result[requesterId] = requestWalletTotals(rows);
    }
    return result;
}
