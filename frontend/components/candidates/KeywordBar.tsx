'use client';

import React, { useEffect, useRef, useState } from 'react';
import { Ban, CircleHelp, FileUp, Plus, Search, Sparkles } from 'lucide-react';
import { looksBoolean, parseBooleanQuery } from '@/backend/lib/candidates/boolean';
import { MAX_JD_LENGTH } from '@/backend/lib/candidates/config';
import { keywordLabel, keywordTerms, type KeywordSuggestion, type KeywordToken, type SearchFilters } from '@/backend/lib/candidates/filters';
import { api } from './api';
import { TokenField } from './FieldPickers';
import { BTN_PRIMARY, BTN_GHOST, CARD, INPUT, OVERLAY, Reveal, Spinner, useUi, WELL } from './ui';

/**
 * How the keyword box reads what is typed (owner 2026-11-15), shown behind a "?" so the bar itself stays quiet.
 * Each row: what to type, what it means.
 */
const HOW_TO: [string, string][] = [
    ['MEP / HVAC / VRF', 'one chip; a candidate needs any one of them'],
    ['+ or on a chip', 'add another word to that chip (pick it or type it)'],
    ['★ on a chip', 'compulsory: every starred chip must match'],
    ['facility AND bms', 'both compulsory'],
    ['facility AND (MEP OR HVAC)', 'facility, and one of MEP or HVAC'],
    ['NOT fresher', 'leave these people out'],
    ['"technical executive"', 'the words together, not anywhere in the CV'],
];

function HowToSearch() {
    const [open, setOpen] = useState(false);
    return (
        <span className="relative inline-flex">
            <button type="button" onClick={() => setOpen(o => !o)} aria-expanded={open} aria-label="How to combine keywords" title="How to combine keywords"
                className="inline-flex h-6 w-6 items-center justify-center rounded-full text-text-tertiary hover:bg-muted hover:text-text-primary">
                <CircleHelp className="h-4 w-4" aria-hidden />
            </button>
            {open && (
                <div role="dialog" aria-label="How to combine keywords" onMouseLeave={() => setOpen(false)} className={`${OVERLAY} absolute left-0 top-full z-40 mt-1 w-[340px] rounded-xl px-3.5 py-3`}>
                    <dl className="space-y-1.5">
                        {HOW_TO.map(([typed, means]) => (
                            <div key={typed} className="grid grid-cols-[150px_minmax(0,1fr)] gap-x-3 text-[13px]">
                                <dt className="truncate font-semibold text-text-primary">{typed}</dt>
                                <dd className="text-text-secondary">{means}</dd>
                            </div>
                        ))}
                    </dl>
                </div>
            )}
        </span>
    );
}

const SAMPLE_MAX = MAX_JD_LENGTH;
const JD_FILE_TYPES = '.pdf,.docx,.txt,.md';

const keyOf = (keywords: string[]) => [...new Set(keywords.map(k => k.trim().toLowerCase()).filter(Boolean))].sort().join('|');
/** A word being typed is asked about once it is this long and the typing has paused this long. */
const AHEAD_MIN = 3;
const AHEAD_MS = 400;

/**
 * AI suggestions for the current keywords, kept per keyword set for this visit so going back to a box is instant.
 *
 * Owner 2026-11-11, quicker: (1) the terms are shown the moment the model answers; nothing waits for the records and
 * no term is dropped for not being on them; (2) how many records carry each term is asked afterwards and filled in
 * beside it; (3) while a keyword is still being typed, its suggestions are already asked for, so they are usually
 * there when Enter is pressed.
 */
function useAiKeywords(orgId: string, keywords: string[], typed: string, enabled: boolean) {
    const key = keyOf(keywords);
    const [cache, setCache] = useState<Record<string, KeywordSuggestion[]>>({});
    const [counted, setCounted] = useState<Record<string, true>>({});
    const asked = useRef(new Set<string>());

    /** One request per keyword set, whoever asks first (the keywords themselves, or the word being typed). */
    const fetchTerms = (wanted: string) => {
        if (!wanted || asked.current.has(wanted)) return;
        asked.current.add(wanted);
        void api<{ suggestions: KeywordSuggestion[] }>('/api/candidates/suggest-keywords', { json: { orgId, keywords: wanted.split('|') } }).then(res => {
            if (res.ok) setCache(c => ({ ...c, [wanted]: res.data.suggestions }));
            else { asked.current.delete(wanted); setCache(c => (wanted in c ? c : { ...c, [wanted]: [] })); }
        });
    };

    // The keywords in the box: asked at once.
    useEffect(() => {
        if (enabled && key) fetchTerms(key);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [enabled, key, orgId]);

    // The word being typed: asked after a short pause, as if it were already a keyword.
    const aheadKey = typed.length >= AHEAD_MIN ? keyOf([...keywords, typed]) : '';
    useEffect(() => {
        if (!enabled || !aheadKey || aheadKey === key) return;
        const t = setTimeout(() => fetchTerms(aheadKey), AHEAD_MS);
        return () => clearTimeout(t);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [enabled, aheadKey, key, orgId]);

    // Once the terms are on screen: how many records carry each.
    const ready = cache[key];
    const needCounts = enabled && !!ready?.length && !counted[key];
    useEffect(() => {
        if (!needCounts) return;
        const ctrl = new AbortController();
        void api<{ counts: KeywordSuggestion[] }>('/api/candidates/suggest-keywords', { json: { orgId, count: ready.map(s => s.text) }, signal: ctrl.signal }).then(res => {
            if (ctrl.signal.aborted) return;
            setCounted(c => ({ ...c, [key]: true }));
            if (!res.ok) return;
            const byText = new Map(res.data.counts.map(c => [c.text.toLowerCase(), c.count]));
            setCache(c => ({ ...c, [key]: (c[key] ?? []).map(s => ({ ...s, count: byText.get(s.text.toLowerCase()) ?? s.count })) }));
        });
        return () => ctrl.abort();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [needCounts, key, orgId]);

    return { suggestions: ready ?? [], loading: enabled && !!key && !ready, counting: needCounts };
}

/**
 * Revamp (owner 2026-11-30): the keyword box is the big search field of the screen (52 px, soft well, a teal glow when
 * it has focus); the Exclude row sits in a dashed red-tinted well under it. `bare` leaves the card out, so the search
 * screen can put the bar inside its own hero card with the title and the live count.
 */
const FIELD_LG = '[&>div>div:first-child]:min-h-[52px] [&>div>div:first-child]:rounded-[14px] [&>div>div:first-child]:border-border [&>div>div:first-child]:bg-surface-elevated [&>div>div:first-child]:px-3.5 [&>div>div:first-child]:transition-[background-color,box-shadow,border-color] [&>div>div:first-child]:duration-200 [&>div>div:first-child:focus-within]:border-primary [&>div>div:first-child:focus-within]:bg-surface [&>div>div:first-child:focus-within]:shadow-[0_0_0_4px_rgba(8,127,156,.14)] [&>div>div:first-child:focus-within]:ring-0 [&_input]:text-[15px]';

export default function KeywordBar({
    orgId, filters, update, reading, onReadJob, jobNote, bare = false,
}: {
    orgId: string;
    filters: SearchFilters;
    update: (patch: Partial<SearchFilters>) => void;
    reading: boolean;
    /** Resolves true when the filters were filled in. Owner 2026-11-15: a file (PDF, Word, text) is read on the server. */
    onReadJob: (job: string | File) => Promise<boolean>;
    jobNote: string;
    /** Without its own card (the host draws one). */
    bare?: boolean;
}) {
    const [excludeOpen, setExcludeOpen] = useState(false);
    const [jobOpen, setJobOpen] = useState(false);
    const [jobText, setJobText] = useState('');
    const excludeRef = useRef<HTMLInputElement | null>(null);
    const jobRef = useRef<HTMLTextAreaElement | null>(null);
    const jobFileRef = useRef<HTMLInputElement | null>(null);
    const [keywordFocus, setKeywordFocus] = useState(false);
    const [typing, setTyping] = useState('');
    // Owner 2026-11-17: "+ or" on a chip. While it is on, every pick (the list, a typed word, an AI suggestion) is
    // added to that chip as another "/" word, and the AI suggests words for that chip only.
    const [orFor, setOrFor] = useState<string | null>(null);
    const orChip = orFor ? filters.keywords.find(k => k.text === orFor) ?? null : null;
    const { suggestions, loading, counting } = useAiKeywords(orgId, orChip ? keywordTerms(orChip) : filters.keywords.map(k => k.text), typing, keywordFocus);

    // A job description can fill in exclusions: open the row so HR sees them.
    const [excludeCount, setExcludeCount] = useState(0);
    if (filters.excludes.length !== excludeCount) {
        setExcludeCount(filters.excludes.length);
        if (filters.excludes.length > excludeCount) setExcludeOpen(true);
    }
    useEffect(() => { if (excludeOpen) excludeRef.current?.focus({ preventScroll: true }); }, [excludeOpen]);
    useEffect(() => { if (jobOpen) jobRef.current?.focus({ preventScroll: true }); }, [jobOpen]);

    const { notify } = useUi();
    /** Words added to the chip "+ or" is on, each once (a word already in any chip is left where it is). */
    const addToChip = (chip: KeywordToken, texts: string[]) => {
        const have = new Set(filters.keywords.flatMap(keywordTerms).map(w => w.toLowerCase()));
        const fresh = texts.map(t => t.trim()).filter((t, i, all) => t && !have.has(t.toLowerCase()) && all.findIndex(x => x.toLowerCase() === t.toLowerCase()) === i);
        if (!fresh.length) return;
        update({ keywords: filters.keywords.map(k => (k.text === chip.text ? { ...k, alts: [...(k.alts ?? []), ...fresh] } : k)) });
    };
    const addKeywords = (texts: string[], required: boolean) => {
        if (orChip) { addToChip(orChip, texts); return; }
        update({ keywords: [...filters.keywords, ...texts.map(text => ({ text, required }))] });
    };
    /** One word out of a chip; the first "/" word takes the lead when the lead goes, and the last word takes the chip. */
    const removeTerm = (chipText: string, term: string) => {
        let lead: string | null = null;
        const keywords = filters.keywords.flatMap(k => {
            if (k.text !== chipText) return [k];
            const rest = keywordTerms(k).filter(w => w.toLowerCase() !== term.toLowerCase());
            if (!rest.length) return [];
            const [text, ...alts] = rest;
            lead = text;
            return [alts.length ? { ...k, text, alts } : { text, required: k.required }];
        });
        // "+ or" stays on the same chip, under its new lead word.
        if (orFor === chipText) setOrFor(lead);
        update({ keywords });
    };
    /**
     * Owner 2026-11-15: "MEP / HVAC", "a AND (b OR c) NOT d" and quoted phrases become chips and excludes. A plain
     * word is left to the box. Something that cannot be read is refused with its reason, and nothing is added.
     */
    const readTyped = (typed: string): boolean => {
        // "+ or" on: "HVAC / VRF" or "HVAC OR VRF" typed in adds each word to the chip.
        if (orChip && /\s\/\s|\/(?=\S)|\sOR\s/.test(typed) && !/(^|\s)(AND|NOT)(\s|$)|[()"]/.test(typed)) {
            addToChip(orChip, typed.split(/\s*\/\s*|\s+OR\s+/));
            return true;
        }
        if (!looksBoolean(typed)) return false;
        const parsed = parseBooleanQuery(typed);
        if (!parsed.ok) { notify(parsed.reason, 'error'); return true; }
        const have = new Set(filters.keywords.map(k => k.text.toLowerCase()));
        const keywords: KeywordToken[] = [...filters.keywords, ...parsed.query.keywords.filter(k => !have.has(k.text.toLowerCase()))];
        const haveEx = new Set(filters.excludes.map(e => e.toLowerCase()));
        const excludes = [...filters.excludes, ...parsed.query.excludes.filter(e => !haveEx.has(e.toLowerCase()))];
        update({ keywords, excludes });
        return true;
    };
    const taken = new Set([...filters.keywords.flatMap(keywordTerms).map(w => w.toLowerCase()), ...filters.excludes.map(e => e.toLowerCase())]);
    const offered = suggestions.filter(s => !taken.has(s.text.toLowerCase()));

    const aiPanel = filters.keywords.length > 0 && (loading || offered.length > 0) ? (
        <div onMouseDown={e => e.preventDefault()} className={`${OVERLAY} absolute inset-x-0 top-full z-40 mt-1 rounded-xl px-3.5 pb-3.5 pt-3`}>
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                <span className="inline-flex items-center gap-1.5 text-[13px] font-bold text-primary-dark"><Sparkles className="h-3.5 w-3.5" aria-hidden />{orChip ? `AI suggested words for ${keywordLabel(orChip)}` : 'AI suggested keywords'}</span>
                {offered.length > 0 && <span className="text-xs text-text-secondary">{orChip ? 'Click one to add it to the chip. The number is how many candidates have the word.' : 'The number is how many candidates have the word; 0 means none yet. Hold Ctrl while clicking to star it.'}</span>}
            </div>
            {loading && !offered.length ? (
                <p className="mt-2.5 flex items-center gap-x-2 gap-y-2 text-sm text-text-secondary"><Spinner className="h-3.5 w-3.5" />Finding related keywords…</p>
            ) : (
                <div className="mt-2.5 flex flex-wrap gap-x-2 gap-y-2">
                    {offered.map(s => (
                        <button key={s.text} type="button" onMouseDown={e => { e.preventDefault(); addKeywords([s.text], e.ctrlKey || e.metaKey); }}
                            title={s.count === null ? 'Add this keyword' : s.count === 0 ? 'No candidate has this word yet. Adding it alone, or starred, will show no one.' : `${s.count} ${s.count === 1 ? 'candidate has' : 'candidates have'} this word`}
                            className="inline-flex h-8 items-center gap-x-1.5 rounded-full border border-border bg-surface px-3 text-[13px] font-semibold text-text-primary transition-colors hover:border-primary">
                            {s.text}
                            {/* The number's place is kept while it is being counted, so the row does not shuffle when it arrives. */}
                            {s.count !== null
                                ? <span className={`min-w-4 text-center text-xs font-medium tabular-nums ${s.count > 0 ? 'text-primary-dark' : 'text-text-tertiary'}`}>{s.count}</span>
                                : counting && <span className="inline-block h-1.5 w-4 animate-pulse rounded-full bg-border" aria-hidden />}
                        </button>
                    ))}
                </div>
            )}
        </div>
    ) : null;

    const readJob = async () => {
        if (await onReadJob(jobText)) setJobOpen(false);
    };
    const readJobFile = async (file: File | undefined) => {
        if (!file) return;
        if (await onReadJob(file)) setJobOpen(false);
        if (jobFileRef.current) jobFileRef.current.value = '';
    };

    return (
        <section aria-label="Keywords" className={bare ? 'space-y-3' : `${CARD} space-y-3 px-5 py-5`}>
            <div>
                <label htmlFor="cand-keywords" className="sr-only">Keywords</label>
                <div className={`min-w-[240px] ${FIELD_LG}`} onFocus={() => setKeywordFocus(true)} onBlur={() => setKeywordFocus(false)}>
                    <TokenField
                        id="cand-keywords"
                        orgId={orgId}
                        field="keyword"
                        tokens={filters.keywords}
                        onAdd={addKeywords}
                        onRemove={text => { if (orFor === text) setOrFor(null); update({ keywords: filters.keywords.filter(k => k.text !== text) }); }}
                        onToggle={text => update({ keywords: filters.keywords.map(k => (k.text === text ? { ...k, required: !k.required } : k)) })}
                        onOr={setOrFor}
                        orTarget={orChip?.text ?? null}
                        onOrDone={() => setOrFor(null)}
                        onRemoveTerm={removeTerm}
                        placeholder={filters.keywords.length ? 'Type another keyword' : 'Start typing a keyword, company or designation'}
                        icon={<Search className="h-5 w-5 shrink-0 text-primary" aria-hidden />}
                        panel={aiPanel}
                        onTyping={setTyping}
                        onTyped={readTyped}
                    />
                </div>
            </div>

            <Reveal open={excludeOpen}>
                <div className="flex flex-wrap items-start gap-x-3 gap-y-1.5 rounded-[14px] border border-dashed border-error/30 bg-error/[.04] px-3 py-2.5 dark:bg-error/[.08]">
                    <label htmlFor="cand-excludes" className="w-[64px] shrink-0 pt-2.5 text-[13px] font-bold text-error">Exclude</label>
                    <div className="min-w-[240px] flex-1 [&>div>div:first-child]:bg-surface">
                        <TokenField
                            id="cand-excludes"
                            orgId={orgId}
                            field="keyword"
                            focusRef={excludeRef}
                            tokens={filters.excludes.map(text => ({ text }))}
                            onAdd={texts => update({ excludes: [...filters.excludes, ...texts] })}
                            onRemove={text => update({ excludes: filters.excludes.filter(e => e !== text) })}
                            placeholder="Words to leave out, like residential"
                            icon={<Ban className="h-4 w-4 shrink-0 text-text-tertiary" aria-hidden />}
                        />
                    </div>
                </div>
            </Reveal>

            <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-2">
                <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
                    <button type="button" onClick={() => setExcludeOpen(o => !o)} aria-expanded={excludeOpen} className="inline-flex h-8 items-center gap-x-1.5 rounded-lg px-2 text-[13px] font-semibold text-primary-dark transition-colors hover:bg-primary/[.08] dark:text-primary">
                        <Plus className={`h-3.5 w-3.5 transition-transform duration-300 ${excludeOpen ? 'rotate-45' : ''}`} aria-hidden strokeWidth={2.5} />
                        {excludeOpen ? 'Close Exclude Keywords' : filters.excludes.length ? `Exclude Keywords (${filters.excludes.length})` : 'Add Exclude Keywords'}
                    </button>
                    <span className="inline-flex items-center gap-x-1 text-xs text-text-tertiary">Star a keyword to make it compulsory.<HowToSearch /></span>
                </div>
                <button type="button" onClick={() => setJobOpen(o => !o)} aria-expanded={jobOpen} className={`${BTN_GHOST} h-8 text-accent-dark hover:bg-accent/10 dark:text-accent`}>
                    <Sparkles className="h-4 w-4" aria-hidden />{jobOpen ? 'Close job description' : 'Paste a job description'}
                </button>
            </div>

            <Reveal open={jobOpen}>
                <div className={`${WELL} space-y-2.5 rounded-2xl px-4 py-4`}>
                    <label htmlFor="cand-job" className="block text-[13px] font-semibold text-text-primary">Job description or plain-English request</label>
                    <textarea
                        id="cand-job"
                        ref={jobRef}
                        rows={4}
                        maxLength={SAMPLE_MAX}
                        value={jobText}
                        onChange={e => setJobText(e.target.value)}
                        placeholder="Paste the job description here. AI fills in the filters, and you can change anything before using them."
                        className={`${INPUT} h-auto min-h-[96px] resize-y py-2.5 leading-relaxed`}
                    />
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-2">
                        <button type="button" onClick={() => void readJob()} disabled={reading || !jobText.trim()} className={BTN_PRIMARY}>
                            {reading && <Spinner />}{reading ? 'Reading…' : 'Fill in the filters'}
                        </button>
                        {/* Owner 2026-11-15: a JD as a file. The server reads its text with the resume readers, then fills the filters. */}
                        <input ref={jobFileRef} type="file" accept={JD_FILE_TYPES} className="sr-only" aria-label="Upload a job description file" onChange={e => void readJobFile(e.target.files?.[0])} />
                        <button type="button" onClick={() => jobFileRef.current?.click()} disabled={reading} className={BTN_GHOST}>
                            <FileUp className="h-4 w-4" aria-hidden />Upload a JD
                        </button>
                        <span className="text-xs text-text-tertiary">PDF, Word or text</span>
                    </div>
                </div>
            </Reveal>
            {jobNote && <p role="status" className="text-[13px] font-semibold text-primary-dark">{jobNote}</p>}
        </section>
    );
}
