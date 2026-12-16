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

/** Words too common in job titles to tell two positions apart. */
const TITLE_NOISE = new Set(['and', 'the', 'for', 'with', 'senior', 'junior', 'assistant', 'executive', 'manager', 'associate', 'head', 'lead']);

function titleWords(text: string): Set<string> {
    return new Set(text.toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length >= 3 && !TITLE_NOISE.has(w)));
}

/**
 * The open position a search is most likely for (owner 2026-12-16: rank against the JD, not the filters): the one whose
 * title shares the most words with the role the search names. '' when no title shares a word, or two tie.
 */
export function likelyPosition(positions: { id: string; title: string; designation?: string | null }[], filters: { resumeSourcedRole?: string; role?: string; designation?: string; keywords?: { text: string }[] }): string {
    const wanted = titleWords([filters.resumeSourcedRole, filters.role, filters.designation, ...(filters.keywords ?? []).map(k => k.text)].filter(Boolean).join(' '));
    if (!wanted.size) return '';
    let best = '';
    let bestScore = 0;
    let tie = false;
    for (const p of positions) {
        const score = [...titleWords(`${p.title} ${p.designation ?? ''}`)].filter(w => wanted.has(w)).length;
        if (score > bestScore) { best = p.id; bestScore = score; tie = false; }
        else if (score === bestScore && score > 0) tie = true;
    }
    return tie ? '' : best;
}

/**
 * The final comparison's order applied to the ranked list (owner 2026-12-16): the compared candidates take the new
 * order at the top, and the scores they already had are handed out again best first, so the percentages still run
 * down the list. Ids not in the list are ignored; candidates not compared keep their place below.
 */
export function applyFinalOrder(results: SearchResult[], order: string[]): SearchResult[] {
    const byId = new Map(results.map(r => [r.record.id, r]));
    const top = [...new Set(order)].map(id => byId.get(id)).filter((r): r is SearchResult => !!r);
    if (top.length < 2) return results;
    const moved = new Set(top.map(r => r.record.id));
    const scores = top.map(r => r.matchPercent).sort((a, b) => (b ?? -1) - (a ?? -1));
    const reordered = top.map((r, i) => ({ ...r, matchPercent: scores[i] }));
    return [...reordered, ...results.filter(r => !moved.has(r.record.id))].map((r, i) => ({ ...r, rank: i + 1 }));
}
