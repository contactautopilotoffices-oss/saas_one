import type { SearchResult } from '@/backend/lib/candidates/types';

/**
 * The ranked groups as one list: best match first; a tie, or a record the AI did not score, keeps the list's own order.
 * `groups[g]` is group g + 1 as the server ranked it; a group still missing is a hole and is skipped.
 */
export function mergeRanked(groups: SearchResult[][]): SearchResult[] {
    const seen = new Set<string>();
    const all: { result: SearchResult; order: number }[] = [];
    groups.forEach((results, g) => results.forEach((result, i) => {
        if (seen.has(result.record.id)) return;
        seen.add(result.record.id);
        all.push({ result, order: g * 10_000 + i });
    }));
    all.sort((a, b) => Number(a.result.matchPercent === null) - Number(b.result.matchPercent === null)
        || (b.result.matchPercent ?? 0) - (a.result.matchPercent ?? 0) || a.order - b.order);
    return all.map(({ result }, i) => ({ ...result, rank: i + 1 }));
}
