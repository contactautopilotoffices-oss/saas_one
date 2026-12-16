'use client';

import React, { Fragment, lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, CircleAlert, Download, ListFilter, Send, Sparkles, UserSearch, X } from 'lucide-react';
import {
    allKeywordTerms, blankFields, EMPTY_FILTERS, filterChips, hasActiveFilter, SORT_LABELS, SORTS,
    type ConflictChoice, type FieldAvailability, type FilterResponse, type FilterSort, type PreferredItem, type SearchFilters, type UnderstandResponse,
} from '@/backend/lib/candidates/filters';
import type { Preferences } from '@/backend/lib/candidates/query-spec';
import { type CandidateRecord, type Position, type RecordStatus, type SearchResponse, type SearchResult } from '@/backend/lib/candidates/types';
import { downloadCsv,recordsToCsv } from './export-csv';
import { api, type ApiResult } from './api';
import BulkOutreachDialog, { type OutreachSelection } from './BulkOutreachDialog';
import type { PanelToggleVariant } from '@/frontend/components/ui/PanelToggle';
import { OptionInput } from './FieldPickers';
import FilterRail, { FilterStrip } from './FilterRail';
import { formatCount } from './format';
import KeywordBar from './KeywordBar';
import JdStrip from './JdStrip';
import SearchFor from './SearchFor';
import QuickView from './QuickView';
import { applyFinalOrder, mergeRanked } from './ranked';
import { useStatusRemark } from './Remarks';
import ResultCard from './ResultCard';
import UnderstoodCard from './UnderstoodCard';
import { Dropdown, Spinner, useUi, type DropdownOption } from './ui';

const CandidateDetails = lazy(() => import('./CandidateDetails'));
const RecordForm = lazy(() => import('./RecordForm'));
const PositionDialog = lazy(() => import('./PipelineView').then(m => ({ default: m.PositionDialog })));
const SavedSearches = lazy(() => import('./PrivacyControls').then(m => ({ default: m.SavedSearches })));
const RequestMatches = lazy(() => import('../recruitment/RequestMatches'));
const RankJdDialog = lazy(() => import('./RankJdDialog'));

function preferLabels(prefer: Preferences): PreferredItem[] {
    const out: PreferredItem[] = [];
    if (prefer.roles?.length) out.push({ key: 'roles', label: `Role: ${prefer.roles.join(' / ')}` });
    if (prefer.locations?.length) out.push({ key: 'locations', label: `Location: ${prefer.locations.join(' / ')}` });
    if (prefer.min_relevant_exp_months !== undefined) out.push({ key: 'min_relevant_exp_months', label: `Relevant exp ≥ ${Math.round((prefer.min_relevant_exp_months / 12) * 10) / 10} yrs` });
    if (prefer.max_notice_days !== undefined) out.push({ key: 'max_notice_days', label: `Notice ≤ ${prefer.max_notice_days} days` });
    if (prefer.max_expected_inhand !== undefined) out.push({ key: 'max_expected_inhand', label: `Expected ≤ ₹${Math.round(prefer.max_expected_inhand / 1000)}K/month` });
    return out;
}

/*
 * Recruitment workspace skin (owner 2026-11-25): white cards with a hairline border on the light grey page, teal as
 * the one action colour and a visible teal focus ring. Tokens only, so dark mode follows.
 *
 * Revamp (owner 2026-11-30, after the reference reels): one hero card holds the title, the live count and the big
 * keyword box; the results bar carries the count, the sort and Rank with AI, with a thin running line while the list
 * loads; the cards rise in; the empty state is a dot grid. Every filter, button and call is the same as before.
 */
const FOCUS = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary';
const PANEL = 'rounded-[18px] border border-border-subtle bg-surface shadow-[var(--w-shadow)]';
const BTN_PRIMARY = `recruitment-primary inline-flex h-9 shrink-0 items-center justify-center gap-x-2 rounded-[10px] bg-primary px-3.5 text-sm font-semibold text-white transition-colors hover:bg-primary-dark disabled:cursor-not-allowed disabled:opacity-50 ${FOCUS}`;
const BTN_SECONDARY = `inline-flex h-9 shrink-0 items-center justify-center gap-x-2 rounded-[10px] border border-border bg-surface px-3.5 text-sm font-semibold text-text-primary transition-[background-color,transform] duration-200 hover:-translate-y-px hover:bg-surface-elevated disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:translate-y-0 ${FOCUS}`;
/** The smaller bordered buttons of the bulk bar. */
const BTN_BAR = `inline-flex h-8 shrink-0 items-center gap-x-1.5 rounded-[10px] border border-border bg-surface px-3 text-sm font-semibold text-text-primary transition-colors hover:bg-surface-elevated disabled:cursor-not-allowed disabled:opacity-60 ${FOCUS}`;
const TEXT_LINK = `rounded font-semibold text-primary underline underline-offset-2 hover:text-primary-dark ${FOCUS}`;

/** The empty state's dot grid (the reels' "all caught up" motif): a few dots glow in turn around the icon. */
const LIT_DOTS = new Set([3, 8, 12, 14, 19, 22, 25, 30, 33, 37, 41]);
function DotGrid({ icon: Icon }: { icon: React.ComponentType<{ className?: string }> }) {
    return (
        <div className="relative grid grid-cols-9 gap-[9px]" aria-hidden>
            {Array.from({ length: 45 }, (_, i) => (
                <span key={i} className={`h-[7px] w-[7px] rounded-full ${LIT_DOTS.has(i) ? 'recruitment-dot-lit bg-primary' : 'bg-border'}`} style={LIT_DOTS.has(i) ? { animationDelay: `${(i * 97) % 2400}ms` } : undefined} />
            ))}
            <span className="absolute left-1/2 top-1/2 flex h-12 w-12 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-[14px] bg-primary/10 ring-[3px] ring-surface">
                <Icon className="h-6 w-6 text-primary-dark dark:text-primary" />
            </span>
        </div>
    );
}

/**
 * The search screen (owner 2026-11-06): keywords and filters change the list at once, straight from the database. AI is
 * optional: it can read a job description into these filters, and rank the current list on request.
 *
 * Redesign (owner 2026-11-11): the same filters, keyword bar and AI ranking, with denser result cards that show the
 * resume lines around the keywords, tick boxes for bulk actions (status, export), and on a wide screen a quick view
 * of the candidate whose name was clicked, beside the list. Opening a candidate shows the resume beside the details.
 */

/** Candidates per list load. Owner 2026-12-15: the next load starts by itself as HR scrolls near the end. */
const PAGE_SIZE = 50;
/** Ranked candidates drawn per step as HR scrolls (every one is ranked; thousands of cards at once would be slow). */
/** "Message all N matches" shows from this many on (the page size it was tied to before loads grew to 50). */
const MESSAGE_ALL_ABOVE = 20;
/** "Rank with AI" groups asked for at the same time (owner 2026-12-15: rank everyone, not the first 45). */
const RANK_AT_ONCE = 4;
/** Candidates in one ranking group, as the server's RANK_POOL (15 from 2026-12-16: each one carries its full resume). */
const RANK_GROUP = 15;
/**
 * Against a JD, the best this many would be compared with each other once every group is scored (server: FINAL_COMPARE).
 * 0 = off. Owner 2026-12-16 ("Switch it off"): on the Legal Executive test the comparison pulled weaker candidates into
 * the top 10 (7 of the hand top 10 after it, 8 before), so the first-pass order is shown. The server step stays.
 */
const FINAL_COMPARE = 0;
/** Above this many candidates, HR confirms first: a long ranking takes minutes and many AI calls. */
const RANK_CONFIRM_ABOVE = 500;
/** One group's usual time, for the estimate in that confirmation (a guess for 15 full resumes, not yet measured live). */
const RANK_GROUP_SECONDS = 60;
const RAIL_MIN = 260;
const RAIL_MAX = 520;
const RAIL_DEFAULT = 280;
/** Keep at least this much for the list beside the panel, gap included. */
const LIST_MIN = 416;
/** Space on the row, so a collapsed app sidebar counts: under OVER_WIDTH the panel slides over; under OPEN_WIDTH it starts as a strip. */
const OVER_WIDTH = 698;
const OPEN_WIDTH = 928;
const RAIL_STORE = 'candidate-search-filters';
/** The quick view beside the list: its width, and the row width from which there is room for it. */
const QUICK_WIDTH = 380;
const QUICK_FROM = 1160;
/** Status changes sent at the same time by "Set status" on the ticked candidates. */

type SortValue = FilterSort | 'match';

interface RailPrefs { width: number; collapsed: boolean | null }

function readRail(): RailPrefs {
    try {
        const saved = JSON.parse(localStorage.getItem(RAIL_STORE) ?? '{}') as Partial<RailPrefs>;
        const width = typeof saved.width === 'number' ? Math.min(RAIL_MAX, Math.max(RAIL_MIN, saved.width)) : RAIL_DEFAULT;
        return { width, collapsed: typeof saved.collapsed === 'boolean' ? saved.collapsed : null };
    } catch {
        return { width: RAIL_DEFAULT, collapsed: null };
    }
}

function saveRail(prefs: RailPrefs) {
    try { localStorage.setItem(RAIL_STORE, JSON.stringify(prefs)); } catch { /* a remembered width is only a convenience */ }
}

function plainResult(record: CandidateRecord, index: number): SearchResult {
    return { rank: index + 1, record, matchPercent: null, criteria: [], reasons: [], missing: [], summary: record.remark ?? '' };
}

export default function SearchView({ orgId, dataVersion, onDataChanged, collapseStyle = 'panel', loadPosition = null, activeTab = true }: {
    orgId: string; dataVersion: number; onDataChanged: () => void;
    activeTab?: boolean;
    /** The filters' collapse button follows the host console's sidebar button (owner 2026-11-09). */
    collapseStyle?: PanelToggleVariant;
    /** Owner 2026-11-15: a saved position to load (its filters, preferences and JD); the nonce reopens the same one. */
    loadPosition?: { position: Position; nonce: number } | null;
}) {
    const { notify, reportError } = useUi();
    const [exporting,setExporting]=useState(false);
    const [filters, setFilters] = useState<SearchFilters>(EMPTY_FILTERS);
    const [page, setPage] = useState(1);
    /** The page of the list on screen; `page` says which one it is. */
    const [list, setList] = useState<{ key: string; page: number; total: number; blankCount: number; records: CandidateRecord[] } | null>(null);
    const [listError, setListError] = useState('');
    const [retry, setRetry] = useState(0);
    const [loading, setLoading] = useState(true);
    const [ranked, setRanked] = useState<SearchResponse | null>(null);
    const [minimumScore, setMinimumScore] = useState('');
    const rankRequest = useRef<AbortController | null>(null);
    const [ranking, setRanking] = useState(false);
    /** While "Rank with AI" works through the groups: how many candidates are ranked so far, of how many. */
    const [rankProgress, setRankProgress] = useState<{ done: number; total: number; comparing?: boolean } | null>(null);
    /** What is ranked so far while groups are still out: shown only if HR stops (owner 2026-12-16: results at the end). */
    const partialRank = useRef<SearchResponse | null>(null);
    /** How many ranked candidates are drawn; more as HR scrolls. */
    /** Owner 2026-12-16: pages of 50 instead of loading more on scroll. The page of the ranked list (all in memory). */
    const [rankPage, setRankPage] = useState(1);
    const resultsTop = useRef<HTMLElement | null>(null);
    /** Every ticked candidate seen on any page, so a tick on page 1 still counts while page 2 is shown. */
    const pickedSeen = useRef(new Map<string, CandidateRecord>());
    const [notices, setNotices] = useState<string[]>([]);
    const [prefer, setPrefer] = useState<Preferences>({});
    const [preferred, setPreferred] = useState<PreferredItem[]>([]);
    const [jobText, setJobText] = useState('');
    const [jobNote, setJobNote] = useState('');
    const [conflicts, setConflicts] = useState<ConflictChoice[]>([]);
    const [jobFileName, setJobFileName] = useState('');
    const [positionOpen, setPositionOpen] = useState(false);
    /** The saved position the loaded JD belongs to, if any. */
    const [positionTitle, setPositionTitle] = useState('');
    /** "Rank with AI" with no JD asks which position first; the ranking starts once that position's JD is in place. */
    const [askJd, setAskJd] = useState(false);
    const [rankPending, setRankPending] = useState(false);
    const [sharedRequest, setSharedRequest] = useState<string | null>(null);
    const [showShared, setShowShared] = useState(false);
    /** Per starred chip: how many more candidates the search returns without it (the JD strip's "+N without"). */
    const [withoutCounts, setWithoutCounts] = useState<{ key: string; counts: Record<string, number | null> }>({ key: '', counts: {} });
    const [reading, setReading] = useState(false);
    const [statusBusy, setStatusBusy] = useState<Record<string, boolean>>({});
    const [loosen, setLoosen] = useState<{ key: string; label: string; count: number; clear: Partial<SearchFilters> } | null>(null);
    const [details, setDetails] = useState<{ record: CandidateRecord; open: boolean } | null>(null);
    const [editor, setEditor] = useState<{ record: CandidateRecord; key: number; open: boolean } | null>(null);
    const [fields, setFields] = useState<{ key: string; data: FieldAvailability } | null>(null);
    const [startingPointsOpen, setStartingPointsOpen] = useState(false);
    // Ticked candidates belong to one set of filters; another search starts with nothing ticked.
    const [pickedState, setPickedState] = useState<{ key: string; ids: string[] }>({ key: '', ids: [] });
    /** The candidate shown in the quick view. Owner 2026-11-11: it is closed until a card is clicked. */
    const [focusId, setFocusId] = useState<string | null>(null);

    const rowRef = useRef<HTMLDivElement | null>(null);
    const [rowWidth, setRowWidth] = useState<number | null>(null);
    const [rail, setRail] = useState<RailPrefs>({ width: RAIL_DEFAULT, collapsed: null });
    const [overOpen, setOverOpen] = useState(false);
    const [dragging, setDragging] = useState(false);
    const dragRef = useRef<{ x: number; width: number; max: number } | null>(null);

    useEffect(() => { setRail(readRail()); }, []);
    useEffect(() => {
        const row = rowRef.current;
        if (!row) return;
        const observer = new ResizeObserver(() => setRowWidth(row.clientWidth));
        observer.observe(row);
        return () => observer.disconnect();
    }, []);

    const over = rowWidth !== null && rowWidth < OVER_WIDTH;
    const collapsed = !over && (rail.collapsed ?? (rowWidth !== null && rowWidth < OPEN_WIDTH));
    /** The row is wide enough for the quick view beside the list (on a narrow one a card opens the full profile). */
    const canQuick = rowWidth !== null && rowWidth >= QUICK_FROM;

    const changeRail = (patch: Partial<RailPrefs>) => setRail(r => {
        const next = { ...r, ...patch };
        saveRail(next);
        return next;
    });

    const update = useCallback((patch: Partial<SearchFilters>) => {
        setSharedRequest(null);
        setShowShared(false);
        setFilters(f => ({ ...f, ...patch }));
        setPage(1);
        setRanked(null);
        setNotices([]);
    }, []);

    const filterKey = JSON.stringify([orgId, filters]);
    const fieldKey = `${orgId}:${dataVersion}`;
    const availability = fields?.key === fieldKey ? fields.data : null;
    const filtersVisible = over ? overOpen : rowWidth !== null && !collapsed;
    const resultsSettled = !!list || !!listError;
    useEffect(() => {
        if (!filtersVisible || !resultsSettled || availability) return;
        const ctrl = new AbortController();
        void api<FieldAvailability>(`/api/candidates/filter-fields?orgId=${encodeURIComponent(orgId)}`, { signal: ctrl.signal }).then(res => {
            if (!ctrl.signal.aborted && res.ok) setFields({ key: fieldKey, data: res.data });
        });
        return () => ctrl.abort();
    }, [orgId, fieldKey, availability, filtersVisible, resultsSettled]);

    useEffect(() => {
        const ctrl = new AbortController();
        setListError('');
        setLoading(true);
        const t = setTimeout(() => {
            void api<FilterResponse>('/api/candidates/filter', { json: { orgId, filters, page, pageSize: PAGE_SIZE }, signal: ctrl.signal, timeoutMs: 20_000 }).then(res => {
                if (ctrl.signal.aborted) return;
                setLoading(false);
                if (!res.ok) { setListError(res.error); if (res.noAccess) reportError(res); return; }
                setListError('');
                setList({ key: filterKey, page, total: res.data.total, blankCount: res.data.blankCount, records: res.data.records });
            });
        }, hasActiveFilter(filters) && page === 1 ? 180 : 0);
        return () => { clearTimeout(t); ctrl.abort(); };
        // filterKey stands for filters; dataVersion refetches after an edit, an upload or a delete in another view.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [filterKey, page, orgId, dataVersion, retry, reportError]);

    const total = list?.key === filterKey ? list.total : null;
    const blankCount = list?.key === filterKey ? list.blankCount : 0;
    const jdSearch = !!(jobText || positionTitle);
    const suggestionKey = JSON.stringify([filterKey, total, dataVersion]);
    useEffect(() => {
        setLoosen(null);
        if (total === null || listError || (!jdSearch && total > 0)) return;
        const chips = filterChips(filters).filter(chip => chip.id !== 'incomplete');
        const required = filters.keywords.filter(k => k.required);
        if (jdSearch && required.length < filters.keywords.length) chips.push({
            id: 'keywords', label: 'optional keyword filter', clear: { keywords: required },
        });
        if (jdSearch && filters.excludes.length) chips.push({
            id: 'excludes', label: 'excluded keywords', clear: { excludes: [] },
        });
        if (!chips.length) return;
        const ctrl = new AbortController();
        void (async () => {
            let best = null;
            for (const chip of chips) {
                const res = await api<{ total: number }>('/api/candidates/filter', { json: { orgId, filters: { ...filters, ...chip.clear }, countOnly: true }, signal: ctrl.signal });
                if (ctrl.signal.aborted) return;
                if (res.ok && res.data.total > total && (!best || res.data.total - total > best.count)) {
                    best = { key: suggestionKey, label: chip.label, count: res.data.total - total, clear: chip.clear };
                }
            }
            setLoosen(best);
        })();
        return () => ctrl.abort();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [suggestionKey, jdSearch, listError]);

    const clearAll = () => {
        setSharedRequest(null);
        setShowShared(false);
        setFilters(f => ({ ...EMPTY_FILTERS, sort: f.sort, expBasis: f.expBasis, salaryBasis: f.salaryBasis, salaryUnit: f.salaryUnit }));
        setPage(1);
        setRanked(null);
        setNotices([]);
        setPrefer({});
        setPreferred([]);
        setJobText('');
        setPositionTitle('');
        setJobNote('');
    };

    const removePreferred = (key: PreferredItem['key']) => {
        setSharedRequest(null);
        setShowShared(false);
        setPrefer(p => { const next = { ...p }; delete next[key]; return next; });
        setPreferred(items => items.filter(i => i.key !== key));
        setRanked(null);
    };

    const readJob = async (job: string | File): Promise<boolean> => {
        setReading(true);
        setJobNote('');
        let res: ApiResult<UnderstandResponse>;
        if (typeof job === 'string') {
            res = await api<UnderstandResponse>('/api/candidates/understand', { json: { orgId, text: job } });
        } else {
            const form = new FormData();
            form.set('orgId', orgId);
            form.set('file', job, job.name);
            res = await api<UnderstandResponse>('/api/candidates/understand', { form });
        }
        setReading(false);
        if (!res.ok) { setJobNote(res.error); if (res.noAccess) reportError(res); return false; }
        if (!res.data.aiParsed) { setJobNote(res.data.notices[0] ?? 'Nothing could be read from that.'); return false; }
        update(res.data.approvedRequest ? { ...EMPTY_FILTERS, ...res.data.filters } : res.data.filters);
        setPrefer(res.data.prefer);
        setPreferred(res.data.preferred);
        setConflicts(res.data.conflicts ?? []);
        setJobText(res.data.summary);
        setJobFileName(res.data.fileName ?? '');
        setPositionTitle(res.data.approvedRequest?.title ?? '');
        setSharedRequest(res.data.approvedRequest?.id ?? null);
        setShowShared(!!res.data.approvedRequest);
        const from = res.data.fileName ? `from ${res.data.fileName}` : 'from the job description';
        const extra = res.data.notices[0] ? ` ${res.data.notices[0]}` : '';
        setJobNote(`Filled in ${from}. Check the filters and change anything you need.${extra}`);
        return true;
    };

    /** Owner 2026-11-15: HR picks one reading of a JD that contradicts itself, or leaves that filter out. */
    const resolveConflict = (index: number, option: ConflictChoice['options'][number] | null) => {
        if (option) update(option.filters);
        setConflicts(cs => cs.filter((_, i) => i !== index));
    };

    // A position opened from the Positions tab, or picked in "Search for" (owner 2026-11-16): its filters, preferences
    // and JD replace what is in the search.
    const applyPosition = (p: Position) => {
        update({ ...EMPTY_FILTERS, ...p.filters });
        setPrefer(p.prefer ?? {});
        setPreferred(preferLabels(p.prefer ?? {}));
        setConflicts([]);
        setJobText(p.jdText ?? '');
        setJobFileName(p.jdFileName ?? '');
        setPositionTitle(p.title);
        setSharedRequest(p.status === 'open' ? p.approvedRequisitionId ?? null : null);
        setShowShared(p.status === 'open' && !!p.approvedRequisitionId);
        setRanked(null);
        setJobNote(`Loaded the position ${p.title}. Check the filters and change anything you need.`);
    };
    const loadNonce = loadPosition?.nonce ?? 0;
    useEffect(() => {
        if (loadPosition) applyPosition(loadPosition.position);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [loadNonce]);

    // "+N without": each starred chip asked for on its own, after the list has settled (one count query per chip).
    const starred = filters.keywords.filter(k => k.required).map(k => k.text);
    const starredKey = suggestionKey;
    /** "N more have one of the starred keywords": the same search with every star taken off, minus this total. */
    const [nearly, setNearly] = useState<{ key: string; n: number | null }>({ key: '', n: null });
    useEffect(() => {
        if (!starred.length || total === null || loading) return;
        const ctrl = new AbortController();
        if (jdSearch) setWithoutCounts({ key: starredKey, counts: Object.fromEntries(starred.map(t => [t, null])) });
        setNearly({ key: starredKey, n: null });
        const count = (keywords: SearchFilters['keywords']) => api<{ total: number }>('/api/candidates/filter',
            { json: { orgId, filters: { ...filters, keywords }, countOnly: true }, signal: ctrl.signal });
        void (async () => {
            // With one keyword, starred or not is the same search, so there is nothing to ask.
            if (filters.keywords.length > 1) {
                const broader = await count(filters.keywords.map(k => ({ ...k, required: false })));
                if (ctrl.signal.aborted) return;
                setNearly({ key: starredKey, n: broader.ok ? Math.max(0, broader.data.total - total) : null });
            }
            if (!jdSearch) return;
            for (const text of starred) {
                const res = await count(filters.keywords.filter(k => k.text !== text));
                if (ctrl.signal.aborted) return;
                setWithoutCounts(current => ({ key: starredKey, counts: { ...current.counts, [text]: res.ok ? Math.max(0, res.data.total - total) : null } }));
            }
        })();
        return () => ctrl.abort();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [starredKey, jdSearch, loading]);
    const nearlyN = starred.length && nearly.key === starredKey ? nearly.n : null;
    let suggestion = loosen?.key === suggestionKey ? loosen : null;
    if (jdSearch && withoutCounts.key === starredKey) {
        for (const [text, count] of Object.entries(withoutCounts.counts)) {
            if (count && count > (suggestion?.count ?? 0)) suggestion = {
                key: suggestionKey, label: `required keyword “${text}”`, count,
                clear: { keywords: filters.keywords.filter(k => k.text !== text) },
            };
        }
    }

    useEffect(() => {
        setRanked(null);
        setRanking(false);
        setRankProgress(null);
        return () => rankRequest.current?.abort();
    }, [filterKey, prefer, jobText, dataVersion]);

    /**
     * Owner 2026-12-15: rank every candidate in the list, not only the first 45. One AI call takes RANK_GROUP, so the
     * groups go RANK_AT_ONCE at a time.
     *
     * Owner 2026-12-16: against a JD, group 1 also reads the JD into a checklist that every other group is scored on,
     * anyone with any of the starred keywords is ranked, and once every group is in, the best FINAL_COMPARE are compared
     * with each other. Nothing is shown until all of that is done ("do all the rankings and only then show all the
     * results"); the button counts the progress, and Stop shows what is ranked so far.
     */
    const rank = async () => {
        if (sharedRequest) { setShowShared(true); return; }
        const estimate = (n: number) => Math.max(1, Math.round((Math.ceil(n / RANK_GROUP) / RANK_AT_ONCE) * RANK_GROUP_SECONDS / 60));
        const expected = total ?? 0;
        if (expected > RANK_CONFIRM_ABOVE) {
            if (!window.confirm(`Rank all ${formatCount(expected)} candidates with AI? It takes about ${estimate(expected)} minutes. Keep this page open; you can stop at any time.`)) return;
        }
        rankRequest.current?.abort();
        const controller = new AbortController();
        rankRequest.current = controller;
        const { signal } = controller;
        const jd = jobText.trim();
        setRanking(true);
        setRanked(null);
        setRankProgress(null);
        setNotices([]);
        partialRank.current = null;
        const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
        /** One request. Too many requests waits and asks again; a later group the AI missed is tried once more. */
        const post = async <T,>(json: Record<string, unknown>, retryMissed: boolean, done: (data: T) => boolean) => {
            for (let busy = 0, tries = 0; ;) {
                const res = await api<T>('/api/candidates/rank', { json: { orgId, jobText, ...json }, signal });
                if (signal.aborted || (res.ok && done(res.data))) return res;
                if (!res.ok && res.status === 429 && busy++ < 8) { await pause(15_000); continue; }
                if (!retryMissed || (!res.ok && (res.noAccess || res.status === 400)) || tries++ >= 1) return res;
                await pause(3000);
            }
        };
        const fetchGroup = (group: number, checklist: SearchResponse['checklist']) =>
            post<SearchResponse>({ filters, prefer, group, widen: !!jd, checklist: checklist ?? undefined }, group > 1, d => d.aiRanked);

        const first = await fetchGroup(1, null);
        if (signal.aborted) return;
        if (!first.ok || !first.data.aiRanked) {
            setRanking(false);
            if (!first.ok) { setNotices([first.error]); if (first.noAccess) reportError(first); }
            else setNotices(first.data.notices);
            return;
        }
        const checklist = first.data.checklist ?? null;
        const size = first.data.topN > 0 ? first.data.topN : RANK_GROUP;
        const matching = first.data.matchingCount;
        // Soft starred keywords can make the list to rank much longer than the one on screen: ask again.
        if (matching > RANK_CONFIRM_ABOVE && matching > expected
            && !window.confirm(`Against the JD, ${formatCount(matching)} candidates have at least one of the starred keywords. Rank them all? It takes about ${estimate(matching)} minutes.`)) {
            setRanking(false);
            return;
        }
        const groups = Math.ceil(matching / size);
        const scored: SearchResult[][] = [first.data.results];
        let compared = first.data.comparedCount;
        const keep = () => {
            partialRank.current = { ...first.data, results: mergeRanked(scored), comparedCount: compared, notices: [] };
            setRankProgress({ done: compared, total: matching });
        };
        keep();
        let next = 2;
        const worker = async () => {
            while (next <= groups && !signal.aborted) {
                const group = next++;
                const res = await fetchGroup(group, checklist);
                if (signal.aborted) return;
                if (res.ok && res.data.aiRanked) {
                    scored[group - 1] = res.data.results;
                    compared += res.data.comparedCount;
                    keep();
                }
            }
        };
        await Promise.all(Array.from({ length: RANK_AT_ONCE }, worker));
        if (signal.aborted) return;

        let results = mergeRanked(scored);
        const notes: string[] = [];
        const finalists = results.filter(r => r.matchPercent !== null).slice(0, FINAL_COMPARE);
        if (FINAL_COMPARE > 0 && checklist && finalists.length >= 2) {
            setRankProgress({ done: compared, total: matching, comparing: true });
            const res = await post<{ order: string[] | null }>({
                checklist,
                compare: finalists.map(r => ({ id: r.record.id, score: r.matchPercent, reasons: r.reasons, missing: r.missing })),
            }, false, d => !!d.order);
            if (signal.aborted) return;
            if (res.ok && res.data.order) results = applyFinalOrder(results, res.data.order);
            else notes.push(`The final comparison of the top ${finalists.length} was unavailable, so they are in first-pass order.`);
        }
        if (matching > expected && expected > 0) notes.push(`Also ranked ${formatCount(matching - expected)} candidates who have only some of the starred keywords; the must-haves they lack lower their score.`);
        if (compared < matching) notes.push(`The AI could not rank ${formatCount(matching - compared)} of ${formatCount(matching)} candidates, so they are not in this list. Remove the ranking and rank again to retry.`);
        setRanked({ ...first.data, results, comparedCount: compared, notices: [] });
        setRanking(false);
        setRankProgress(null);
        setNotices(notes);
    };

    // Runs after the reset above, once the borrowed JD is in state, so the ranking reads it and is not cleared by it.
    useEffect(() => {
        if (!rankPending) return;
        setRankPending(false);
        void rank();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [rankPending]);

    /** The position chosen in "Rank against which job?": its JD and preferences score the list; the filters stay. */
    const rankAgainst = (p: Position | null) => {
        setAskJd(false);
        if (!p) { void rank(); return; }
        const merged: Preferences = { ...(p.prefer ?? {}), ...prefer };
        setPrefer(merged);
        setPreferred(preferLabels(merged));
        setJobText(p.jdText ?? '');
        setJobFileName(p.jdFileName ?? '');
        setPositionTitle(p.title);
        setJobNote(`Ranking against the position ${p.title}. Your filters are unchanged.`);
        setRankPending(true);
    };

    /** Stop a ranking that is still running; what is ranked so far is shown, without the final comparison. */
    const stopRanking = () => {
        rankRequest.current?.abort();
        setRanking(false);
        if (partialRank.current) setRanked(partialRank.current);
        if (rankProgress?.comparing) setNotices(['Stopped before the top candidates were compared with each other, so they are in first-pass order.']);
        else if (rankProgress) setNotices([`Stopped after ranking ${formatCount(rankProgress.done)} of ${formatCount(rankProgress.total)} candidates. Only those are in this list.`]);
        setRankProgress(null);
    };

    const removeRanking = () => {
        rankRequest.current?.abort();
        setRanking(false);
        setRankProgress(null);
        setRanked(null);
        setNotices([]);
    };

    // The saved record replaces the one on screen; what only the list knows (the resume lines for these keywords) stays.
    const replaceRecord = (record: CandidateRecord) => {
        const merge = (old: CandidateRecord): CandidateRecord => ({ ...old, ...record });
        setList(prev => prev && { ...prev, records: prev.records.map(r => (r.id === record.id ? merge(r) : r)) });
        setRanked(prev => prev && { ...prev, results: prev.results.map(x => (x.record.id === record.id ? { ...x, record: merge(x.record) } : x)) });
        setDetails(d => (d && d.record.id === record.id ? { ...d, record: merge(d.record) } : d));
    };

    const saveStatus = async (record: CandidateRecord, status: RecordStatus, remark: string | null) => {
        if (status === record.status) return;
        setStatusBusy(b => ({ ...b, [record.id]: true }));
        const res = await api<{ record: CandidateRecord }>(`/api/candidates/${encodeURIComponent(record.id)}`, { method: 'PATCH', json: { orgId, status, ...(remark ? { actionRemark: remark } : {}) } });
        setStatusBusy(b => ({ ...b, [record.id]: false }));
        if (!res.ok) { reportError(res); return; }
        replaceRecord(res.data.record);
        notify(`${record.fullName}: status updated`, 'success');
        onDataChanged();
    };
    // Owner 2026-11-15: "Others" asks for a remark first; every other status changes at once, as before.
    const { change: changeStatus, dialog: statusRemarkDialog } = useStatusRemark(saveStatus);

    const onHandleDown = (e: React.PointerEvent<HTMLButtonElement>) => {
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        dragRef.current = { x: e.clientX, width: rail.width, max: Math.max(RAIL_DEFAULT, Math.min(RAIL_MAX, (rowWidth ?? 0) - LIST_MIN - (canQuick && focusId ? QUICK_WIDTH + 16 : 0))) };
        setDragging(true);
    };
    const onHandleMove = (e: React.PointerEvent<HTMLButtonElement>) => {
        const d = dragRef.current;
        if (d) setRail(r => ({ ...r, width: Math.max(RAIL_MIN, Math.min(d.max, d.width + e.clientX - d.x)) }));
    };
    const onHandleUp = () => {
        if (!dragRef.current) return;
        dragRef.current = null;
        setDragging(false);
        setRail(r => { saveRail(r); return r; });
    };
    const onHandleKey = (e: React.KeyboardEvent) => {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
        e.preventDefault();
        changeRail({ width: Math.max(RAIL_MIN, Math.min(RAIL_MAX, rail.width + (e.key === 'ArrowRight' ? 16 : -16))) });
    };

    const records = list?.key === filterKey ? list.records : [];
    const thresholdActive = !!ranked && minimumScore !== '';
    const results: SearchResult[] = ranked
        ? ranked.results.filter(r => !thresholdActive || (r.matchPercent !== null && r.matchPercent >= Number(minimumScore)))
        : records.map(plainResult);
    const active = hasActiveFilter(filters) || preferred.length > 0;
    const activeCount = filterChips(filters).length + filters.keywords.length + filters.excludes.length;
    const sortOptions = useMemo<DropdownOption<SortValue>[]>(() => [
        ...(ranked ? [{ value: 'match' as const, label: 'Best AI match' }] : []),
        ...SORTS.map(value => ({ value, label: SORT_LABELS[value] })),
    ], [ranked]);
    const isRanked = !!ranked;
    // Owner 2026-12-16: pages of 50. The plain list asks the server for one page at a time; the ranked list is all here
    // (every candidate was ranked) and is cut into pages on screen.
    useEffect(() => { setRankPage(1); }, [filterKey, minimumScore, isRanked]);
    const listedCount = isRanked ? results.length : total ?? 0;
    const pageCount = Math.max(1, Math.ceil(listedCount / PAGE_SIZE));
    const currentPage = Math.min(isRanked ? rankPage : page, pageCount);
    const shownResults = isRanked ? results.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE) : results;
    const firstShown = shownResults.length ? (currentPage - 1) * PAGE_SIZE + 1 : 0;
    // A list that shrank under the page on screen (an edit, a delete elsewhere) moves to its last page.
    useEffect(() => {
        if (!isRanked && total !== null && total > 0 && page > pageCount) setPage(pageCount);
    }, [isRanked, total, page, pageCount]);
    const goToPage = (next: number) => {
        const to = Math.max(1, Math.min(pageCount, next));
        if (to === currentPage) return;
        if (isRanked) setRankPage(to); else setPage(to);
        resultsTop.current?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    };
    const showBlanks = blankCount > 0 && !ranked;

    // Bulk actions on the ticked candidates (owner 2026-11-11).
    const picked = pickedState.key === filterKey ? pickedState.ids : [];
    for (const x of results) if (picked.includes(x.record.id)) pickedSeen.current.set(x.record.id, x.record);
    const pickedRecords = picked.map(id => results.find(x => x.record.id === id)?.record ?? pickedSeen.current.get(id)).filter((r): r is CandidateRecord => !!r);
    const exportSelected=async()=>{
        if(exporting||!pickedRecords.length)return;setExporting(true);
        const rows=[...pickedRecords];const audited=await api('/api/candidates/audit',{json:{orgId,action:'export',count:rows.length,what:'selected search results'}});
        setExporting(false);if(!audited.ok){notify('Export stopped: the audit record could not be saved.','error');return;}
        downloadCsv(`candidate-search-${new Date().toISOString().slice(0,10)}.csv`,recordsToCsv(rows));
        notify(`${rows.length} search results exported`,'success');
    };
    const allPicked = shownResults.length > 0 && shownResults.every(x => picked.includes(x.record.id));
    const pick = (record: CandidateRecord, on: boolean) => setPickedState({ key: filterKey, ids: on ? [...picked.filter(id => id !== record.id), record.id] : picked.filter(id => id !== record.id) });
    const pickAll = (on: boolean) => setPickedState({ key: filterKey, ids: on ? results.map(x => x.record.id) : [] });
    /** "Select all on this page": ticks or unticks this page and keeps the ticks on other pages. */
    const pickShown = (on: boolean) => {
        const ids = shownResults.map(x => x.record.id);
        setPickedState({ key: filterKey, ids: on ? [...picked.filter(id => !ids.includes(id)), ...ids] : picked.filter(id => !ids.includes(id)) });
    };
    const [bulkSend, setBulkSend] = useState<OutreachSelection | null>(null);

    // Open only for a card that was clicked and is still in the list; a new search that drops it closes the view.
    const focused = canQuick && focusId ? results.find(x => x.record.id === focusId) ?? null : null;

    return (
        <div className="space-y-4">
            {statusRemarkDialog}
            {askJd && <Suspense fallback={null}><RankJdDialog orgId={orgId} filters={filters} onRank={rankAgainst} onClose={() => setAskJd(false)} /></Suspense>}
            {bulkSend && <BulkOutreachDialog orgId={orgId} {...bulkSend} open onClose={() => setBulkSend(null)} />}
            {positionOpen && <Suspense fallback={<Spinner />}><PositionDialog
                open orgId={orgId}
                seed={{ title: jobFileName ? jobFileName.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ') : '', jdText: jobText, jdFileName: jobFileName || undefined, filters, prefer }}
                onClose={() => setPositionOpen(false)}
                onSaved={p => { setPositionOpen(false); setPositionTitle(p.title); onDataChanged(); }}
            /></Suspense>}
            {/* The hero card: the screen's name with the live count, the keyword box, and the saved starting points. */}
            <section aria-label="Search for candidates" className={`${PANEL} space-y-4 px-5 py-5`}>
                <header className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2">
                    <div className="min-w-0">
                        <h2 className="font-display text-[22px] font-bold tracking-[-0.02em] text-text-primary">Build your shortlist</h2>
                        {!showShared && <p role="status" className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm text-text-secondary">
                            <span className="tabular-nums">{total === null ? (listError ? 'Results unavailable' : 'Loading…') : `${formatCount(total)} ${total === 1 ? 'candidate' : 'candidates'}`}</span>
                            {total !== null && starred.length > 0 && <span>· {starred.length === 1 ? 'have the starred keyword' : 'have every starred keyword'}{nearlyN ? ` · ${formatCount(nearlyN)} more have ${starred.length === 2 ? 'one of the two' : 'some of them'}` : ''}</span>}
                            {loading && total !== null && <Spinner className="h-3.5 w-3.5 text-text-tertiary" />}
                        </p>}
                    </div>
                </header>
                <KeywordBar bare orgId={orgId} filters={filters} update={update} reading={reading} onReadJob={readJob} jobNote={jobNote} />
                <details onToggle={e => setStartingPointsOpen(e.currentTarget.open)} className="group rounded-2xl bg-surface-elevated px-4 py-3">
                    <summary className={`flex cursor-pointer list-none items-center gap-x-2 text-sm font-semibold text-text-primary [&::-webkit-details-marker]:hidden ${FOCUS} rounded-lg`}>
                        <ChevronRight className="h-4 w-4 text-text-tertiary transition-transform duration-200 group-open:rotate-90" aria-hidden />Start from a role or a saved search
                    </summary>
                    {startingPointsOpen && <div className="mt-3 space-y-3">
                        <SearchFor orgId={orgId} dataVersion={dataVersion} onPosition={applyPosition} />
                        <div className="flex flex-wrap items-center gap-2 text-sm">
                            <label htmlFor="search-resume-role" className="font-medium text-text-secondary">Designation / role sourced for</label>
                            <OptionInput id="search-resume-role" orgId={orgId} field="resumeSourcedRole" value={filters.resumeSourcedRole ?? ''}
                                onChange={resumeSourcedRole => update({ resumeSourcedRole })} placeholder="Search uploaded resume designations" />
                        </div>
                        <Suspense fallback={<Spinner />}><SavedSearches orgId={orgId} filters={filters} onLoad={f => { clearAll(); update({ ...EMPTY_FILTERS, ...f }); }} /></Suspense>
                    </div>}
                </details>
            </section>
            {jobText && (
                <JdStrip
                    filters={filters}
                    update={update}
                    title={positionTitle || jobFileName || 'the job description'}
                    fileName={jobFileName}
                    withoutCounts={withoutCounts.key === starredKey ? withoutCounts.counts : Object.fromEntries(starred.map(t => [t, null]))}
                    conflicts={conflicts}
                    onResolveConflict={resolveConflict}
                    onSavePosition={() => setPositionOpen(true)}
                    savedAsPosition={!!positionTitle}
                />
            )}

            <div ref={rowRef} className="flex items-start gap-x-4 gap-y-4">
                {over && overOpen && <button type="button" aria-label="Close filters" onClick={() => setOverOpen(false)} className="fixed inset-0 z-[79] bg-black/30" />}

                <div
                    style={over ? undefined : { flexBasis: collapsed ? 56 : rail.width }}
                    className={over
                        ? `fixed inset-y-0 left-0 z-[80] w-[min(360px,100vw)] transition-[transform,visibility] duration-300 ease-[var(--w-ease-patient)] motion-reduce:transition-none ${overOpen ? 'visible translate-x-0' : 'invisible -translate-x-full'}`
                        : `sticky top-[var(--panel-sticky-top,5rem)] min-w-0 shrink-0 grow-0 ${dragging ? '' :'transition-[flex-basis] duration-300 ease-[var(--w-ease-patient)] motion-reduce:transition-none'}`}
                >
                    <aside aria-label="Filters" className={`${over ? 'h-full rounded-none border-y-0 border-l-0 shadow-[var(--w-shadow-drag)]' : 'max-h-[calc(100dvh/var(--app-zoom,1)-6rem)]'} ${PANEL} overflow-y-auto overscroll-contain transition-[padding] duration-300 ${collapsed ? 'p-1.5' : 'px-4 py-4'}`}>
                        {collapsed
                            ? <FilterStrip activeCount={activeCount} onExpand={() => changeRail({ collapsed: false })} collapseStyle={collapseStyle} />
                            : (
                                <FilterRail
                                    collapseStyle={collapseStyle}
                                    orgId={orgId}
                                    filters={filters}
                                    update={update}
                                    availability={availability}
                                    canClear={active}
                                    onClear={clearAll}
                                    onCollapse={() => (over ? setOverOpen(false) : changeRail({ collapsed: true }))}
                                    collapseLabel={over ? 'Close filters' : 'Collapse filters'}
                                />
                            )}
                    </aside>
                    {!over && !collapsed && (
                        <button
                            type="button"
                            role="separator"
                            aria-orientation="vertical"
                            aria-label="Resize filters. Use the left and right arrow keys."
                            aria-valuemin={RAIL_MIN}
                            aria-valuemax={RAIL_MAX}
                            aria-valuenow={rail.width}
                            title="Drag to resize. Double-click to reset."
                            onPointerDown={onHandleDown}
                            onPointerMove={onHandleMove}
                            onPointerUp={onHandleUp}
                            onPointerCancel={onHandleUp}
                            onKeyDown={onHandleKey}
                            onDoubleClick={() => changeRail({ width: RAIL_DEFAULT })}
                            className="group absolute inset-y-0 -right-3.5 flex w-3 cursor-col-resize touch-none items-center justify-center rounded-md"
                        >
                            <span className="block h-10 w-1 rounded-full bg-border transition-all duration-200 group-hover:h-16 group-hover:bg-primary group-focus-visible:h-16 group-focus-visible:bg-primary group-active:h-16 group-active:bg-primary" aria-hidden />
                        </button>
                    )}
                </div>

                <section ref={resultsTop} aria-label="Search results" className="min-w-0 flex-1 scroll-mt-24 space-y-3">
                    {suggestion && !loading && !listError && (
                        <button type="button" className={BTN_SECONDARY} onClick={() => update(suggestion.clear)}>
                            Remove {suggestion.label} to see {formatCount(suggestion.count)} more {suggestion.count === 1 ? 'candidate' : 'candidates'}{showShared ? ' in résumé search' : ''}
                        </button>
                    )}
                    {showShared && sharedRequest ? <>
                        {activeTab && <Suspense fallback={<Spinner />}><RequestMatches key={sharedRequest} org={orgId} id={sharedRequest} /></Suspense>}
                        <button type="button" className={BTN_SECONDARY} onClick={() => setShowShared(false)}>Show filtered résumés</button>
                    </> : <>
                    {/* The results bar: the count, the sort, and Rank with AI (it acts on this list). A thin line runs
                        along its top while a changed search is loading. */}
                    <div className={`${PANEL} relative flex flex-wrap items-center justify-between gap-x-3 gap-y-2 overflow-hidden px-3 py-2.5`}>
                        {loading && list && <span className="recruitment-indeterminate" aria-hidden />}
                        <div className="flex min-w-0 flex-wrap items-center gap-2.5">
                            {over && (
                                <button type="button" onClick={() => setOverOpen(true)} aria-expanded={overOpen} aria-label={activeCount ? `Filters, ${activeCount} in use` : 'Filters'} className={BTN_SECONDARY}>
                                    <ListFilter className="h-4 w-4" aria-hidden />Filters
                                    {activeCount > 0 && <span aria-hidden className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1.5 text-[11px] font-bold text-white">{activeCount}</span>}
                                </button>
                            )}
                            <p className="text-sm text-text-secondary">
                                {total === null ? (listError ? 'Results unavailable' : 'Loading results…') : <>Showing <span className="font-semibold tabular-nums text-text-primary">{firstShown ? `${formatCount(firstShown)}–${formatCount(firstShown + shownResults.length - 1)}` : '0'}</span> of <span className="tabular-nums">{formatCount(isRanked ? results.length : total)}</span></>}
                            </p>
                            {ranked && (
                                <span className="inline-flex h-7 items-center gap-x-1.5 rounded-full bg-accent-light px-2.5 text-xs font-semibold text-accent-dark dark:bg-accent/15 dark:text-accent">
                                    <Sparkles className="h-3.5 w-3.5" aria-hidden />{thresholdActive ? 'Ranked by AI' : `Ranked all ${formatCount(ranked.results.length)} by AI`}
                                </span>
                            )}
                        </div>
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-2">
                            <span className="text-[13px] font-medium text-text-secondary">Sort by</span>
                            <div className="w-[200px] max-w-full">
                                <Dropdown
                                    variant="compact"
                                    label="Sort"
                                    value={ranked ? 'match' : filters.sort}
                                    options={sortOptions}
                                    onChange={value => { if (value !== 'match') update({ sort: value }); }}
                                />
                            </div>
                            {ranked && !ranking && <button type="button" onClick={removeRanking} className={BTN_SECONDARY}><X className="h-4 w-4" aria-hidden />Remove ranking</button>}
                            {ranking && <button type="button" onClick={stopRanking} className={BTN_SECONDARY}><X className="h-4 w-4" aria-hidden />Stop</button>}
                            <button type="button" onClick={() => (jobText.trim() || sharedRequest ? void rank() : setAskJd(true))} disabled={ranking || (!total && !sharedRequest) || !!ranked} className={`${BTN_PRIMARY} recruitment-ai`}>
                                {ranking ? <Spinner /> : <Sparkles className="h-4 w-4" aria-hidden />}
                                <span aria-live="polite">{ranking ? (rankProgress ? (rankProgress.comparing ? 'Comparing the top candidates…' : `Ranked ${formatCount(rankProgress.done)} of ${formatCount(rankProgress.total)}`) : (jobText.trim() ? 'Reading the JD…' : 'Ranking…')) : ranked ? 'Ranked' : 'Rank with AI'}</span>
                            </button>
                        </div>
                    </div>

                    {ranked && <div className={`${PANEL} flex flex-wrap items-center gap-3 px-4 py-3`}>
                        <label className="flex items-center gap-2 text-sm font-semibold">Minimum match score
                            <select value={minimumScore} onChange={e => { setMinimumScore(e.target.value); pickAll(false); }}
                                className="rounded-lg border border-border bg-surface px-2 py-1.5 text-text-primary">
                                <option value="">All ranked results</option>
                                {Array.from({ length: 101 }, (_, score) => <option key={score} value={score}>{score}%</option>)}
                            </select>
                        </label>
                        {thresholdActive && <>
                            <span role="status" className="text-sm text-text-secondary">{formatCount(results.length)} of {formatCount(ranked.comparedCount)} compared meet the cutoff</span>
                            <button type="button" className={BTN_PRIMARY} disabled={!results.length}
                                onClick={() => setBulkSend({ applicationIds: results.map(r => r.record.id), jobApplication: true })}>
                                <Send className="h-4 w-4" aria-hidden />Send job application to {formatCount(results.length)}
                            </button>
                        </>}
                    </div>}

                    {active && (
                        <UnderstoodCard
                            filters={filters}
                            update={update}
                            preferred={preferred}
                            onRemovePreferred={removePreferred}
                            conflicts={jobText ? [] : conflicts}
                            onResolveConflict={resolveConflict}
                            total={ranked?.matchingCount ?? total ?? 0}
                            shown={results.length}
                            comparedCount={ranked?.comparedCount ?? null}
                        />
                    )}

                    {showBlanks && (
                        <p className="flex flex-wrap items-center gap-x-1 gap-y-1 text-[13px] text-text-secondary">
                            {filters.includeBlank
                                ? `Showing ${formatCount(blankCount)} with blank details.`
                                : `${formatCount(blankCount)} more ${blankCount === 1 ? 'has' : 'have'} blank details.`}
                            <button type="button" onClick={() => update({ includeBlank: !filters.includeBlank })} className={TEXT_LINK}>
                                {filters.includeBlank ? 'Hide them' : 'Show them'}
                            </button>
                        </p>
                    )}

                    {notices.length > 0 && (
                        <ul className="space-y-2" aria-live="polite">
                            {notices.map(n => (
                                <li key={n} className={`${PANEL} flex gap-2.5 bg-amber-50 px-4 py-3 text-sm text-text-primary dark:bg-amber-400/10`}>
                                    <CircleAlert className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden />{n}
                                </li>
                            ))}
                        </ul>
                    )}

                    {listError && (
                        <div role="alert" className={`${PANEL} flex flex-wrap items-center gap-3 bg-red-50 px-4 py-4 text-sm text-text-primary dark:bg-red-400/10`}>
                            <CircleAlert className="h-4 w-4 shrink-0 text-error" aria-hidden /><span>{listError}</span>
                            <button type="button" onClick={() => setRetry(n => n + 1)} className={BTN_SECONDARY}>Retry search</button>
                        </div>
                    )}

                    {/* While the first list loads: three shimmering placeholders the shape of a card. */}
                    {total === null && !listError && [0, 1, 2].map(i => (
                        <div key={i} aria-hidden className={`${PANEL} flex gap-x-4 px-5 py-5`}>
                            <div className="recruitment-shimmer h-12 w-12 shrink-0 rounded-full" />
                            <div className="flex-1 space-y-2.5">
                                <div className="recruitment-shimmer h-3.5 w-1/3" />
                                <div className="recruitment-shimmer h-3 w-1/2" />
                                <div className="flex gap-x-1.5"><div className="recruitment-shimmer h-6 w-[72px]" /><div className="recruitment-shimmer h-6 w-[90px]" /><div className="recruitment-shimmer h-6 w-16" /></div>
                                <div className="recruitment-shimmer h-3 w-4/5" />
                            </div>
                        </div>
                    ))}

                    {total === 0 && !listError && (
                        <div className={`${PANEL} flex flex-col items-center gap-y-3 px-4 py-10 text-center`}>
                            <DotGrid icon={UserSearch} />
                            <p className="mt-2 font-display text-[17px] font-bold text-text-primary">{active ? 'No candidates match' : 'No candidates yet'}</p>
                            {!suggestion && <p className="max-w-sm text-sm text-text-secondary">{active ? 'Try removing a few filters or keywords.' : 'Upload a sheet from the Sheets tab to get started.'}</p>}
                        </div>
                    )}

                    {results.length > 0 && (
                        <div className={`flex min-h-12 flex-wrap items-center gap-x-2 gap-y-1.5 rounded-2xl border px-3 py-2 transition-colors duration-200 ${pickedRecords.length ? 'border-primary/30 bg-primary/[.06]' : 'border-border-subtle bg-surface shadow-[var(--w-shadow)]'}`} aria-live="polite">
                            <label className="mr-1 inline-flex cursor-pointer items-center gap-x-2 gap-y-2 text-sm font-semibold text-text-primary">
                                <input type="checkbox" checked={allPicked} onChange={e => pickShown(e.target.checked)} className={`h-4 w-4 cursor-pointer rounded accent-primary ${FOCUS}`} />
                                {pickedRecords.length ? <span><span className="tabular-nums">{formatCount(pickedRecords.length)}</span> selected</span> : (pageCount > 1 ? 'Select all on this page' : 'Select all shown')}
                            </label>
                            {/* Workspace skin (owner 2026-11-25): the bar takes a light teal tint while something is ticked. */}
                            {pickedRecords.length > 0 && (
                                <>
                                    <button type="button" onClick={()=>void exportSelected()} disabled={exporting} className={BTN_BAR}><Download className="h-4 w-4"/>Export to Excel</button>
                                    <button type="button" onClick={() => setBulkSend({ applicationIds: pickedRecords.map(r => r.id) })} className={BTN_BAR}><Send className="h-4 w-4" aria-hidden />Send message</button>
                                    <button type="button" onClick={() => pickAll(false)} className={`ml-auto inline-flex h-8 items-center gap-x-1 rounded-lg px-2 text-sm font-semibold text-text-secondary hover:bg-muted hover:text-text-primary ${FOCUS}`}><X className="h-3.5 w-3.5" aria-hidden />Clear</button>
                                </>
                            )}
                            {!thresholdActive && !loading && !listError && total !== null && total > MESSAGE_ALL_ABOVE && (
                                <button type="button" onClick={() => setBulkSend({ search: { filters, total } })} className={BTN_BAR}><Send className="h-4 w-4" aria-hidden />Message all {formatCount(total)} matches</button>
                            )}
                        </div>
                    )}

                    <ol className="space-y-3">
                        {shownResults.map(res => (
                            <li key={res.record.id}>
                                <ResultCard
                                    result={res}
                                    blankFields={filters.includeBlank ? blankFields(res.record, filters) : []}
                                    statusBusy={!!statusBusy[res.record.id]}
                                    onStatus={changeStatus}
                                    onOpen={record => setDetails({ record, open: true })}
                                    checked={picked.includes(res.record.id)}
                                    onCheck={pick}
                                    focused={focused?.record.id === res.record.id}
                                    onFocus={canQuick ? record => setFocusId(record.id) : undefined}
                                />
                            </li>
                        ))}
                    </ol>

                    {listError && !isRanked && list?.key === filterKey && (
                        <div className="flex justify-center">
                            <button type="button" onClick={() => setRetry(n => n + 1)} className={BTN_SECONDARY}>Retry loading this page</button>
                        </div>
                    )}
                    {pageCount > 1 && <Pager page={currentPage} count={pageCount} busy={loading && !isRanked} onGo={goToPage} />}
                    </>}
                </section>

                {!showShared && focused && (
                    <div style={{ flexBasis: QUICK_WIDTH }} className="sticky top-[var(--panel-sticky-top,5rem)] min-w-0 shrink-0 grow-0">
                        <QuickView
                            result={focused}
                            onOpen={record => setDetails({ record, open: true })}
                            onStatus={changeStatus}
                            statusBusy={!!statusBusy[focused.record.id]}
                            onClose={() => setFocusId(null)}
                        />
                    </div>
                )}
            </div>

            <Suspense fallback={<Spinner />}>
            {details && (
                <CandidateDetails
                    orgId={orgId}
                    onChanged={onDataChanged}
                    keywords={allKeywordTerms(filters.keywords)}
                    record={details.record}
                    open={details.open}
                    onClose={() => setDetails(d => (d ? { ...d, open: false } : d))}
                    onEdit={() => {
                        setDetails(d => (d ? { ...d, open: false } : d));
                        setEditor(e => ({ record: details.record, key: (e?.key ?? 0) + 1, open: true }));
                    }}
                />
            )}
            {editor && (
                <RecordForm
                    key={editor.key}
                    orgId={orgId}
                    record={editor.record}
                    open={editor.open}
                    onClose={() => setEditor(e => (e ? { ...e, open: false } : e))}
                    onSaved={record => {
                        replaceRecord(record);
                        setEditor(e => (e ? { ...e, open: false } : e));
                        setDetails({ record, open: true });
                        onDataChanged();
                    }}
                />
            )}
            </Suspense>
        </div>
    );
}

/** Pages of 50 under the list (owner 2026-12-16): Previous, the first and last pages around the one on screen, Next. */
function Pager({ page, count, busy, onGo }: { page: number; count: number; busy: boolean; onGo: (page: number) => void }) {
    const nums = [...new Set([1, page - 1, page, page + 1, count])].filter(n => n >= 1 && n <= count).sort((a, b) => a - b);
    const item = `inline-flex h-9 min-w-9 items-center justify-center rounded-[10px] px-3 text-sm font-semibold tabular-nums transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${FOCUS}`;
    const plain = `${item} border border-border bg-surface text-text-primary hover:bg-surface-elevated`;
    return (
        <nav aria-label="Result pages" className="flex flex-col items-center gap-y-2 pt-1">
            <div className="flex flex-wrap items-center justify-center gap-1.5">
                <button type="button" onClick={() => onGo(page - 1)} disabled={page <= 1 || busy} className={plain}><ChevronLeft className="h-4 w-4" aria-hidden />Previous</button>
                {nums.map((n, i) => (
                    <Fragment key={n}>
                        {i > 0 && n - nums[i - 1] > 1 && <span aria-hidden className="px-1 text-text-tertiary">…</span>}
                        <button type="button" onClick={() => onGo(n)} disabled={busy && n !== page} aria-current={n === page ? 'page' : undefined} aria-label={`Page ${n}`}
                            className={n === page ? `${item} bg-primary text-white` : plain}>{n}</button>
                    </Fragment>
                ))}
                <button type="button" onClick={() => onGo(page + 1)} disabled={page >= count || busy} className={plain}>Next<ChevronRight className="h-4 w-4" aria-hidden /></button>
            </div>
            <p className="flex items-center gap-x-2 text-[13px] text-text-secondary">{busy && <Spinner className="h-3.5 w-3.5" />}Page {page} of {count}</p>
        </nav>
    );
}
