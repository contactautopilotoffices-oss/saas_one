'use client';

import RecordForm from './RecordForm';
import type {CandidateInput} from '@/backend/lib/candidates/types';
import React, { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { CircleAlert, CircleCheck, FileSpreadsheet, ListChecks, Pencil, RotateCcw, SlidersHorizontal, Trash2, Upload, X } from 'lucide-react';
import { SHEET_FIELDS, type SheetField, type SheetMapping, type SheetSplits } from '@/backend/lib/candidates/sheet-fields';
import type { reviewSheet } from '@/backend/lib/candidates/import-review';
import { sourceLabel } from '@/backend/lib/candidates/types';
import {
    type CandidateSheet, type ImportSummary, type ReindexResponse, type SheetsResponse, type SourceKind, type UploadConflict, type UploadMode,
} from '@/backend/lib/candidates/types';
import Skeleton from '@/frontend/components/ui/Skeleton';
import { api, apiUpload, qs } from './api';
import { DeleteSheetDialog } from './DangerDialogs';
import { formatCount, formatDate } from './format';
import IssuesModal, { IssueJobChip } from './IssuesModal';
import TrackerConnections from './TrackerConnections';
import { useRecruitmentSources } from './useRecruitmentSources';
import UploadConflictModal from './UploadConflictModal';
import { EASE_PATIENT, Spinner, useUi } from './ui';
import {
    EmptyBlock, K_BTN, K_BTN_GHOST, K_BTN_GHOST_DANGER, K_BTN_PRIMARY, K_CARD, K_FIELD, K_ICON_BTN, K_LABEL, K_TABLE, K_TD, K_TH, K_TH_R, K_TR, K_WELL,
    PageHeader, Segmented, SelectPill, StatusPill,
} from './page-kit';

type ImportPreview = NonNullable<Awaited<ReturnType<typeof reviewSheet>>['preview']>;

const MAX_BYTES = 4 * 1024 * 1024;
const ACCEPT = '.xlsx,.xls,.csv';
const EXT_OK = /\.(xlsx|xls|csv)$/i;
/**
 * Owner 2026-11-03: HR uploads and watches a progress bar; preparing records for search happens in the background and
 * never shows an error. While a sheet is being prepared the list refreshes quietly every POLL_MS, and every NUDGE_MS
 * the page asks the server to keep going (the every-minute cron finishes the job when nobody has the page open).
 */
const POLL_MS = 4000;
const NUDGE_MS = 20_000;

type Loaded = { key: string; data: SheetsResponse | null; error: string };
/** The upload in progress: sending the file (with the share sent), then the server saving the rows. */
type UploadProgress = { phase: 'sending' | 'saving'; fraction: number; name: string };

function ProgressBar({ fraction, label }: { fraction: number; label: string }) {
    const pct = Math.round(Math.min(1, Math.max(0, fraction)) * 100);
    return (
        <span className="block h-1.5 w-full overflow-hidden rounded-full bg-border" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
            <span className="block h-full rounded-full bg-primary transition-[width] duration-500 ease-[var(--w-ease-patient)]" style={{ width: `${pct}%` }} />
        </span>
    );
}

/** Share of a sheet's records ready for search (0-1). */
function preparedShare(sheet: CandidateSheet): number {
    return sheet.liveRecordCount > 0 ? (sheet.liveRecordCount - sheet.pendingIndexCount) / sheet.liveRecordCount : 1;
}

const MODE_LABEL: Record<UploadMode, string> = {
    new: 'Imported as a new sheet',
    replace: 'Replaced the old sheet',
    merge: 'Merged into the existing sheet',
};

/** The numbers under an import. "With resume" (phase 2) only once the resume update is applied. */
function summaryTiles(s: ImportSummary): [string, number][] {
    const tiles: [string, number][] = [
        ['Rows read', s.rowsRead],
        ['Records added', s.recordsAdded],
        ['Records updated', s.recordsUpdated],
        ['Rows flagged', s.rowsFlagged],
        ['Rows skipped', s.rowsSkipped],
        ['New candidates', s.newCandidates],
        ['Matched existing', s.matchedCandidates],
        // Owner 2026-11-16: rows for people the team already had before this upload (kept, noted on the row).
        ['Already in the database', s.alreadyKnownRows ?? 0],
    ];
    if (s.candidatesWithResume !== null) tiles.push(['With resume', s.candidatesWithResume]);
    // Owner 2026-12-15: people whose match HR must confirm wait in Candidates → Duplicate review.
    if (s.heldForReview) tiles.push(['Sent to Duplicate review', s.heldForReview]);
    // Owner 2026-12-16: rows of people the database refused; the reason is in View issues.
    if (s.notSaved) tiles.push(['Not saved (see View issues)', s.notSaved]);
    return tiles;
}

/** `inlineError={false}`: the caller shows the failure text itself (phone cards put it on its own line). */
function SheetStatus({ sheet, inlineError = true, preparing = false }: { sheet: CandidateSheet; inlineError?: boolean; preparing?: boolean }) {
    if (sheet.status === 'importing') {
        return <span className="inline-flex h-6 items-center gap-1.5 whitespace-nowrap rounded-full bg-stone-50 px-2.5 text-xs font-semibold text-stone-800 ring-1 ring-inset ring-stone-200 dark:bg-stone-500/15 dark:text-stone-300 dark:ring-stone-500/30"><Spinner className="h-3 w-3" />Importing</span>;
    }
    if (sheet.status === 'failed') {
        return (
            <span className="inline-flex min-w-0 flex-col">
                <span><StatusPill tone="red">Failed</StatusPill></span>
                {inlineError && sheet.error && <span className="mt-0.5 max-w-[240px] break-words text-xs text-text-secondary">{sheet.error}</span>}
            </span>
        );
    }
    if (preparing && sheet.pendingIndexCount > 0) {
        const share = preparedShare(sheet);
        return (
            <span className="inline-flex w-36 flex-col gap-x-1 gap-y-1">
                <span className="flex items-center justify-between gap-x-2 gap-y-2 text-xs font-semibold text-text-secondary">
                    <span className="inline-flex items-center gap-1.5"><Spinner className="h-3 w-3" />Preparing</span>
                    <span className="tabular-nums">{Math.floor(share * 100)}%</span>
                </span>
                <ProgressBar fraction={share} label={`${sheet.name}: preparing for search`} />
            </span>
        );
    }
    return <StatusPill tone="green">Ready</StatusPill>;
}

function Uploads({ n }: { n: number }) {
    return n > 1 ? <span className="whitespace-nowrap tabular-nums">merged {n - 1}×</span> : <span className="tabular-nums text-text-tertiary">1</span>;
}

export default function SheetsView({ orgId, dataVersion, onDataChanged }: { orgId: string; dataVersion: number; onDataChanged: () => void }) {
    const { notify, reportError } = useUi();
    const { sources, error: sourceError } = useRecruitmentSources(orgId);
    const [deleted, setDeleted] = useState(false);
    const [workspace, setWorkspace] = useState<'library' | 'import' | 'connections'>('library');
    const [nonce, setNonce] = useState(0);
    const [loaded, setLoaded] = useState<Loaded | null>(null);

    const [dragOver, setDragOver] = useState(false);
    const [progress, setProgress] = useState<UploadProgress | null>(null);
    const uploading = progress !== null;
    const [uploadError, setUploadError] = useState('');
    const [review, setReview] = useState<{file:File;mode?:UploadMode;preview:ImportPreview}|null>(null);
    const [mapping,setMapping]=useState<SheetMapping>({});
    const [headerRow,setHeaderRow]=useState(0);
    const [corrections,setCorrections]=useState<Record<number,CandidateInput>>({}),[editRow,setEditRow]=useState<ImportPreview['rows'][number]|null>(null);
    const [reviewDirty,setReviewDirty]=useState(false);
    // Owner 2026-12-15: role names for the sheet, per role in it or one for every row; sent back with the approval.
    const [roleMap,setRoleMap]=useState<Record<string,string>>({});
    const [roleForAll,setRoleForAll]=useState('');
    // Owner 2026-12-15: columns cut in two ("Company / Designation"); HR can change the parts or stop the split.
    const [splits,setSplits]=useState<SheetSplits>({});
    // Owner 2026-12-15: the review is one short summary card; column matches and the rows stay folded until asked for.
    const [showColumns,setShowColumns]=useState(false),[showFlagged,setShowFlagged]=useState(false);
    const [editingRole,setEditingRole]=useState<string|null>(null),[roleDraft,setRoleDraft]=useState(''),[allRoleOpen,setAllRoleOpen]=useState(false);
    const [summary, setSummary] = useState<ImportSummary | null>(null);
    const [pendingFile, setPendingFile] = useState<File | null>(null);
    const [conflict, setConflict] = useState<UploadConflict['conflict'] | null>(null);
    const [conflictOpen, setConflictOpen] = useState(false);
    const [busyMode, setBusyMode] = useState<'replace' | 'merge' | null>(null);

    const [issues, setIssues] = useState<{ sheet: CandidateSheet; key: number } | null>(null);
    const [issuesOpen, setIssuesOpen] = useState(false);
    // `key` remounts the dialog so its choice and typed confirmation start empty each time.
    const [deleteTarget, setDeleteTarget] = useState<{ sheet: CandidateSheet; key: number } | null>(null);
    const [deleteOpen, setDeleteOpen] = useState(false);
    const [deleteBusy, setDeleteBusy] = useState<'soft' | 'permanent' | null>(null);
    const [busyId, setBusyId] = useState<string | null>(null);

    const inputRef = useRef<HTMLInputElement | null>(null);
    const mounted = useRef(true);
    useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

    const key = JSON.stringify([orgId, deleted, dataVersion, nonce]);
    useEffect(() => {
        const ctrl = new AbortController();
        void api<SheetsResponse>(`/api/candidates/sheets${qs({ orgId, deleted })}`, { signal: ctrl.signal }).then(res => {
            if (ctrl.signal.aborted) return;
            if (!res.ok) { if (res.noAccess) reportError(res); setLoaded({ key, data: null, error: res.error }); return; }
            setLoaded({ key, data: res.data, error: '' });
        });
        return () => ctrl.abort();
    }, [key, orgId, deleted, reportError]);

    const loading = loaded?.key !== key;
    const sheets = loaded?.data?.sheets ?? [];
    const anyImporting = sheets.some(s => s.status === 'importing');
    const preparing = !deleted && sheets.some(s => s.status === 'ready' && s.pendingIndexCount > 0);

    // A sheet importing (e.g. another person's upload) or being prepared for search: refresh the list quietly, keeping
    // the same key so the table does not dim. A failed refresh is ignored (the next one tries again).
    useEffect(() => {
        if ((!anyImporting && !preparing) || loading) return;
        const ctrl = new AbortController();
        const t = setTimeout(() => {
            void api<SheetsResponse>(`/api/candidates/sheets${qs({ orgId, deleted })}`, { signal: ctrl.signal }).then(res => {
                if (!ctrl.signal.aborted && res.ok) setLoaded({ key, data: res.data, error: '' });
            });
        }, POLL_MS);
        return () => { clearTimeout(t); ctrl.abort(); };
    }, [anyImporting, preparing, loading, loaded, key, orgId, deleted]);

    // While preparing, ask the server to keep going. Its answer is not shown: progress comes from the list above.
    useEffect(() => {
        if (!preparing) return;
        let stopped = false;
        let running = false;
        const nudge = () => {
            if (running || stopped) return;
            running = true;
            void api<ReindexResponse>('/api/candidates/reindex', { json: { orgId } }).finally(() => { running = false; });
        };
        const t = setInterval(nudge, NUDGE_MS);
        return () => { stopped = true; clearInterval(t); };
    }, [preparing, orgId]);

    const reload = () => setNonce(n => n + 1);
    // Owner 2026-11-16: where the sheet came from (optional): own search, a job portal, a vendor and its name.
    const [uploadSource, setUploadSource] = useState<{ kind: '' | SourceKind; name: string }>({ kind: '', name: '' });

    const upload = async (original: File, mode?: UploadMode, approve=false, refresh=false) => {
        setUploadError('');
        let file = original;
        if (!EXT_OK.test(file.name)) { setUploadError('Choose an Excel (.xlsx, .xls) or CSV file.'); return; }
        // Owner 2026-12-15: a big Excel file is shrunk in the browser first (formatting and pictures dropped, every value
        // kept); the smaller file is what the preview and the approval both send.
        if (file.size > MAX_BYTES && !/\.csv$/i.test(file.name)) {
            setProgress({ phase: 'sending', fraction: 0, name: file.name });
            const { shrinkWorkbook } = await import('./shrink-sheet');
            const small = shrinkWorkbook(await file.arrayBuffer());
            if (!mounted.current) return;
            setProgress(null);
            if (small && small.byteLength < file.size) file = new File([small as BlobPart], file.name, { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
        }
        if (file.size > MAX_BYTES) { setUploadError(`That file is ${(file.size / (1024 * 1024)).toFixed(1)} MB${file !== original ? ' even after removing its formatting' : ''}. The limit is 4 MB. Split the rows into two files and upload each.`); return; }
        if (!mode) setSummary(null);
        if (mode === 'replace' || mode === 'merge') setBusyMode(mode);
        setProgress({ phase: 'sending', fraction: 0, name: file.name });

        const form = new FormData();
        form.set('orgId', orgId);
        form.set('file', file);
        form.set('mapping',JSON.stringify(approve || refresh ? mapping : {}));
        form.set('corrections',JSON.stringify(approve || refresh ? corrections : {}));
        if(!approve&&!refresh)setCorrections({});
        form.set('headerRow',String(approve || refresh ? headerRow : 0));
        form.set('roles',JSON.stringify(approve || refresh ? Object.fromEntries(Object.entries(roleMap).filter(([,v])=>v.trim())) : {}));
        form.set('roleForAll',approve || refresh ? roleForAll.trim() : '');
        form.set('splits',JSON.stringify(approve || refresh ? splits : {}));
        if(approve && review) form.set('reviewId',review.preview.reviewId);
        if (mode) form.set('mode', mode);
        // Owner 2026-11-16: where the sheet came from (optional).
        if (uploadSource.kind) { form.set('sourceKind', uploadSource.kind); if (uploadSource.name.trim()) form.set('sourceName', uploadSource.name.trim()); else form.set('sourceName', sources[uploadSource.kind] ?? uploadSource.kind); }
        const res = await apiUpload<ImportSummary | {preview:ImportPreview}>(
            '/api/candidates/sheets', form,
            fraction => { if (mounted.current) setProgress(p => (p && p.phase === 'sending' ? { ...p, fraction } : p)); },
            () => { if (mounted.current) setProgress(p => (p ? { ...p, phase: 'saving', fraction: 1 } : p)); },
        );
        if (!mounted.current) return;
        setProgress(null);
        setBusyMode(null);

        if (!res.ok) {
            const body = res.body as Partial<UploadConflict> | null;
            if (res.status === 409 && body?.conflict) {
                setPendingFile(file);
                setConflict(body.conflict);
                setConflictOpen(true);
                return;
            }
            setConflictOpen(false);
            // Shown inline under the drop zone. 4xx answers are things HR can fix (file type, size, no header row) and
            // carry a plain message; anything else gets one calm sentence (details are in the server logs).
            setUploadError(res.status === 504
                ? 'The import took longer than the server allows and was stopped. Some candidates may already be saved: check Records, then upload the same sheet again (people already saved are matched, not added twice).'
                : res.status === 0 || res.status >= 500
                ? 'The upload could not be finished. Please check the connection and try again in a minute.'
                : res.error);
            if (res.noAccess) reportError(res);
            return;
        }
        setConflictOpen(false);
        setPendingFile(null);
        if('preview' in res.data) {
            setReview({file,mode,preview:res.data.preview});
            // The preview's column matches and role names (remembered, AI or HR's) become the choices approval sends back.
            setMapping(res.data.preview.mapping);setSplits(res.data.preview.splits);setRoleMap(res.data.preview.roleMap);setRoleForAll(res.data.preview.roleForAll??'');
            if(!refresh) setHeaderRow(0);
            setReviewDirty(false);
            return;
        }
        setReview(null);
        setSummary(res.data);
        if (deleted) setDeleted(false);
        notify(`${res.data.sheet.name} imported`, 'success');
        reload();
        onDataChanged();
    };

    // Owner 2026-12-15: a change in the review (a role name, a column, a corrected row) refreshes the preview by itself.
    const refreshReview=useRef<()=>void>(()=>{});
    useEffect(()=>{refreshReview.current=()=>{if(review)void upload(review.file,review.mode,false,true);};});
    useEffect(()=>{
        if(!review||!reviewDirty||uploading)return;
        const t=setTimeout(()=>refreshReview.current(),600);
        return ()=>clearTimeout(t);
    },[review,reviewDirty,uploading,mapping,splits,roleMap,roleForAll,headerRow,corrections]);

    const pickFile = (files: FileList | null) => {
        const f = files?.[0];
        if (f) void upload(f);
        if (inputRef.current) inputRef.current.value = '';
    };

    const askDelete = (sheet: CandidateSheet) => {
        setDeleteTarget(t => ({ sheet, key: (t?.key ?? 0) + 1 }));
        setDeleteOpen(true);
    };

    const doDelete = async () => {
        const s = deleteTarget?.sheet;
        if (!s) return;
        setDeleteBusy('soft');
        const res = await api<{ ok: true }>(
            `/api/candidates/sheets/${encodeURIComponent(s.id)}${qs({ orgId })}`, { method: 'DELETE' },
        );
        if (!mounted.current) return;
        setDeleteBusy(null);
        if (!res.ok) { reportError(res); return; }
        setDeleteOpen(false);
        if (summary?.sheet.id === s.id) setSummary(null);
        notify(`${s.name} moved to deleted`, 'success');
        reload(); onDataChanged();
    };

    const doRestore = async (s: CandidateSheet) => {
        setBusyId(s.id);
        const res = await api<{ sheet: CandidateSheet }>(`/api/candidates/sheets/${encodeURIComponent(s.id)}/restore`, { json: { orgId } });
        setBusyId(null);
        // 409 here carries a plain { error } (a newer sheet with the same name exists): reportError shows it verbatim.
        if (!res.ok) { reportError(res); return; }
        notify(`${s.name} restored`, 'success');
        reload(); onDataChanged();
    };

    const actions = (s: CandidateSheet, compact = false) => deleted ? (
        <>
            <button type="button" onClick={() => void doRestore(s)} disabled={busyId === s.id} className={K_BTN_GHOST}>
                {busyId === s.id ? <Spinner /> : <RotateCcw className="h-4 w-4" />}Restore
            </button>
        </>
    ) : (
        <>
            {/* A job on this sheet's flagged rows goes on after the box is closed (owner 2026-11-12); its progress shows here. */}
            <IssueJobChip sheet={s} />
            <button type="button" onClick={() => { setIssues(x => ({ sheet: s, key: (x?.key ?? 0) + 1 })); setIssuesOpen(true); }} disabled={s.status !== 'ready'}
                className={K_BTN_GHOST} title={s.flaggedCount ? `${formatCount(s.flaggedCount)} rows need review` : 'Rows fixed automatically or skipped'}>
                <ListChecks className="h-4 w-4" />{compact ? 'Issues' : 'View issues'}
            </button>
            <button type="button" onClick={() => askDelete(s)} disabled={busyId === s.id || s.status === 'importing'} className={K_BTN_GHOST_DANGER} aria-label={`Delete ${s.name}`}>
                <Trash2 className="h-4 w-4" />{compact ? 'Delete' : <span className="sr-only">Delete</span>}
            </button>
        </>
    );

    const liveTotal = sheets.reduce((n, x) => n + x.liveRecordCount, 0);
    const flaggedTotal = sheets.reduce((n, x) => n + x.flaggedCount, 0);
    return (
        <div className="space-y-5">
            <PageHeader title="Sheets"
                sub={loaded?.data ? (deleted
                    ? `${formatCount(sheets.length)} deleted ${sheets.length === 1 ? 'sheet' : 'sheets'}`
                    : `${formatCount(sheets.length)} ${sheets.length === 1 ? 'sheet' : 'sheets'} · ${formatCount(liveTotal)} live records${flaggedTotal ? ` · ${formatCount(flaggedTotal)} flagged` : ''}`) : 'Sourcing sheets and trackers'}
                actions={<button type="button" onClick={() => { setWorkspace('import'); inputRef.current?.click(); }} disabled={uploading} className={K_BTN_PRIMARY}><Upload className="h-4 w-4" aria-hidden />Upload sheet</button>} />

            <Segmented label="Sheet workspace" value={workspace} onChange={setWorkspace} options={[{value:'library',label:'Source library'}, {value:'import',label:'Import a sheet'}, {value:'connections',label:'Connected trackers'}]} />
            <div hidden={workspace !== 'import'} className="space-y-4">
            <div className="recruitment-hero"><h2 className="text-lg font-semibold">Bring your sourcing data together</h2><p className="mt-2 text-sm text-text-secondary">Upload a sheet, review the import result, then resolve flagged rows before using them in recruitment.</p></div>
            {/* Upload */}
            <div
                onDragOver={e => { e.preventDefault(); if (!dragOver) setDragOver(true); }}
                onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragOver(false); }}
                onDrop={e => { e.preventDefault(); setDragOver(false); if (!uploading) pickFile(e.dataTransfer.files); }}
                className={`relative flex flex-col items-center rounded-xl border-2 border-dashed px-4 py-8 text-center transition-colors duration-200 sm:py-9 ${dragOver ? 'border-primary bg-primary/[.06]' : 'border-border bg-surface'}`}
            >
                {progress ? (
                    <div aria-live="polite" className="flex w-full max-w-sm flex-col items-center">
                        <Spinner className="h-7 w-7 text-primary" />
                        <p className="mt-3 max-w-full truncate text-sm font-semibold text-text-primary" title={progress.name}>{progress.name}</p>
                        <p className="mt-1 text-sm text-text-secondary">
                            {progress.phase === 'sending'
                                ? <>Uploading… <span className="tabular-nums">{Math.round(progress.fraction * 100)}%</span></>
                                : 'Saving candidates… this takes a few seconds'}
                        </p>
                        <div className="mt-3 w-full">
                            <ProgressBar fraction={progress.phase === 'sending' ? progress.fraction * 0.5 : 0.75} label="Upload progress" />
                        </div>
                    </div>
                ) : (
                    <>
                        <span className="inline-flex h-11 w-11 items-center justify-center rounded-full bg-primary/10 text-primary" aria-hidden>
                            <FileSpreadsheet className="h-5 w-5" />
                        </span>
                        <p className="mt-3 text-[15px] font-semibold text-text-primary">Drop a sourcing sheet here</p>
                        <p className="mt-1 text-sm text-text-tertiary">Excel (.xlsx, .xls) or CSV, up to 4 MB</p>
                        <button type="button" onClick={() => inputRef.current?.click()} className={`${K_BTN} mt-4`}>
                            <Upload className="h-4 w-4" />Choose file
                        </button>
                    </>
                )}
                <input ref={inputRef} type="file" accept={ACCEPT} className="sr-only" tabIndex={-1} aria-hidden onChange={e => pickFile(e.target.files)} />
            </div>

            {/* Owner 2026-11-16: where the sheet came from. Optional; a vendor's rows for people the team already had are noted. */}
            <div className="flex flex-wrap items-center gap-x-2 gap-y-2 text-sm text-text-secondary">
                <span aria-hidden>This sheet is from</span>
                {sourceError && <p role="alert" className="text-sm text-error">{sourceError}</p>}
                <SelectPill label="Where this sheet is from" value={uploadSource.kind} onChange={v => setUploadSource(s => ({ ...s, kind: v as '' | SourceKind }))} disabled={!!progress}>
                    <option value="">Not said (optional)</option>
                    {Object.entries(sources).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
                </SelectPill>
                {(uploadSource.kind === 'vendor' || uploadSource.kind === 'portal') && (
                    <input value={uploadSource.name} onChange={e => setUploadSource(s => ({ ...s, name: e.target.value }))} disabled={!!progress} maxLength={120}
                        placeholder={uploadSource.kind === 'vendor' ? 'Vendor name' : 'Portal name (LinkedIn, Indeed…)'} aria-label={uploadSource.kind === 'vendor' ? 'Vendor name' : 'Portal name'} className={`${K_FIELD} w-56`} />
                )}
            </div>

            {editRow&&<RecordForm key={editRow.rowNumber} orgId={orgId} record={null} open title={`Review source row ${editRow.rowNumber}`} initialInput={editRow.cleaned??{fullName:editRow.name??''}} draftKey={`excel-review:${editRow.rowNumber}`} onClose={()=>setEditRow(null)} onSaved={()=>{}} onReview={async input=>{setCorrections(c=>({...c,[editRow.rowNumber]:input}));setReviewDirty(true);return null;}}/>}
            {review && (()=>{
                const p=review.preview;
                const fieldOf=(c:ImportPreview['columns'][number])=>Object.hasOwn(mapping,c.header)?mapping[c.header]:c.field;
                const understood=[...new Set(p.columns.flatMap(c=>splits[c.header]?splits[c.header].fields.filter((f):f is SheetField=>!!f):fieldOf(c)?[fieldOf(c) as SheetField]:[]))].map(f=>SHEET_FIELDS[f].toLowerCase());
                const details=p.columns.filter(c=>!splits[c.header]&&!fieldOf(c)).length;
                const ready=p.report.imported+p.report.merged;
                const flaggedRows=p.rows.filter(r=>r.cleaned&&r.issues.some(i=>!i.startsWith('Fixed: ')));
                const plural=(n:number,one:string,many:string)=>`${formatCount(n)} ${n===1?one:many}`;
                const saveRole=(value:string)=>{const v=roleDraft.trim();if(v&&v!==(roleMap[value]??'')){setRoleMap(m=>({...m,[value]:v}));setReviewDirty(true);}setEditingRole(null);};
                const saveAll=()=>{const v=roleDraft.trim();if(v){setRoleForAll(v);setReviewDirty(true);}setAllRoleOpen(false);};
                return <section className={`${K_CARD} flex flex-col gap-5 p-6`} aria-label="Review spreadsheet import">
                <div className="flex items-start justify-between gap-4">
                    <div className="min-w-0">
                        <p className="flex items-center gap-2 truncate text-sm text-text-secondary"><FileSpreadsheet size={16} aria-hidden="true" />{review.file.name}{p.remembered?' · same layout as last time':''}</p>
                        <h3 className="mt-1 text-2xl font-semibold text-text-primary">{ready?`${plural(ready,'candidate','candidates')} ready to import`:'No candidates to import'}</h3>
                        {p.report.merged>0&&<p className="mt-1 text-sm text-text-secondary">{plural(p.report.merged,'of them updates','of them update')} an existing candidate.</p>}
                    </div>
                    <button type="button" className={K_ICON_BTN} aria-label="Cancel this import" disabled={uploading} onClick={()=>setReview(null)}><X size={18} aria-hidden="true" /></button>
                </div>

                <ul className="flex flex-col gap-2 text-[15px] text-text-primary">
                    {understood.length>0&&<li className="flex items-start gap-2.5"><CircleCheck size={20} className="mt-px shrink-0 text-green-600" aria-hidden="true" /><span>{understood.length>7?`${understood.slice(0,7).join(', ')} and ${understood.length-7} more`:understood.join(', ')} understood</span></li>}
                    {details>0&&<li className="flex items-start gap-2.5"><CircleCheck size={20} className="mt-px shrink-0 text-green-600" aria-hidden="true" /><span>{plural(details,'other column','other columns')} kept as candidate details</span></li>}
                    {p.report.flagged>0
                        ?<li className="flex flex-wrap items-start gap-2.5"><CircleAlert size={20} className="mt-px shrink-0 text-amber-600" aria-hidden="true" /><span>{plural(p.report.flagged,'candidate needs','candidates need')} a look <span className="text-sm text-text-secondary">· {p.issueGroups.slice(0,3).map(g=>`${g.kind.toLowerCase()} (${g.rows})`).join(', ')}{p.issueGroups.length>3?', …':''} · you can fix them together after import</span></span>
                            {flaggedRows.length>0&&<button type="button" className="text-sm font-semibold text-primary-dark underline underline-offset-2" onClick={()=>setShowFlagged(v=>!v)}>{showFlagged?'Hide':'See them'}</button>}</li>
                        :ready>0&&<li className="flex items-start gap-2.5"><CircleCheck size={20} className="mt-px shrink-0 text-green-600" aria-hidden="true" /><span>Every row is complete. Nothing to check.</span></li>}
                    {p.report.rejected>0&&<li className="flex items-start gap-2.5"><CircleAlert size={20} className="mt-px shrink-0 text-text-tertiary" aria-hidden="true" /><span>{plural(p.report.rejected,'row is','rows are')} skipped (no candidate name)</span></li>}
                </ul>
                {showFlagged&&<div className={`${K_WELL} max-h-56 overflow-auto p-3 text-sm`}>
                    {flaggedRows.map(row=><div key={row.rowNumber} className="flex items-center justify-between gap-3 border-b border-border py-2 last:border-0">
                        <span className="min-w-0"><span className="font-semibold">{row.name}</span> <span className="text-text-secondary">· {row.issues.filter(i=>!i.startsWith('Fixed: ')).join('; ')}</span></span>
                        <button type="button" className={K_BTN_GHOST} disabled={uploading} onClick={()=>setEditRow(row)}>Correct</button>
                    </div>)}
                </div>}

                {p.roles.length>0&&<div className="flex flex-col gap-2.5">
                    <p className="text-[11px] font-semibold uppercase tracking-[.05em] text-text-secondary">Roles{roleForAll.trim()?'':' · click one to rename'}</p>
                    <div className="flex flex-wrap gap-2">
                        {roleForAll.trim()
                            ?<span className="inline-flex h-11 items-center gap-2 rounded-full border border-border bg-surface px-4 text-sm font-medium text-text-primary">Everyone: {roleForAll.trim()}<span className="rounded-full bg-primary/10 px-2 py-0.5 text-xs font-semibold text-primary-dark">{formatCount(ready)}</span></span>
                            :p.roles.map(role=>editingRole===role.value
                                ?<span key={role.value} className="inline-flex h-11 items-center gap-1 rounded-full border-2 border-primary bg-surface pl-3 pr-1">
                                    <input autoFocus aria-label={`New name for ${role.value}`} maxLength={200} className="h-8 w-44 bg-transparent text-sm text-text-primary outline-none" value={roleDraft} onChange={e=>setRoleDraft(e.target.value)} onKeyDown={e=>{if(e.key==='Enter')saveRole(role.value);if(e.key==='Escape')setEditingRole(null);}} />
                                    <button type="button" className="h-8 rounded-full bg-primary-dark px-3 text-xs font-semibold text-white" onClick={()=>saveRole(role.value)}>Save</button>
                                </span>
                                :<button type="button" key={role.value} disabled={uploading} title={role.value!==(roleMap[role.value]??role.title)?`In the sheet: “${role.value}”${role.open?'':' · no open position yet'}`:role.open?'Open position':'No open position yet'} onClick={()=>{setEditingRole(role.value);setRoleDraft(roleMap[role.value]??role.title);}} className="inline-flex h-11 items-center gap-2 rounded-full border border-border bg-surface px-4 text-sm font-medium text-text-primary transition-colors hover:bg-surface-elevated">
                                    {roleMap[role.value]??role.title}
                                    <span className="rounded-full bg-primary/10 px-2 py-0.5 text-xs font-semibold text-primary-dark">{formatCount(role.rows)}</span>
                                    <Pencil size={13} className="text-text-tertiary" aria-hidden="true" />
                                </button>)}
                    </div>
                    {allRoleOpen
                        ?<div className="flex flex-wrap items-center gap-2">
                            <input autoFocus aria-label="Role for every candidate" maxLength={200} className={`${K_FIELD} w-64`} placeholder="Marketing Intern" value={roleDraft} onChange={e=>setRoleDraft(e.target.value)} onKeyDown={e=>{if(e.key==='Enter')saveAll();if(e.key==='Escape')setAllRoleOpen(false);}} />
                            <button type="button" className={K_BTN} onClick={saveAll}>Use for everyone</button>
                            <button type="button" className={K_BTN_GHOST} onClick={()=>setAllRoleOpen(false)}>Cancel</button>
                        </div>
                        :roleForAll.trim()
                            ?<button type="button" className="self-start text-sm font-semibold text-primary-dark underline underline-offset-2" disabled={uploading} onClick={()=>{setRoleForAll('');setReviewDirty(true);}}>Use the roles from the sheet</button>
                            :<button type="button" className="self-start text-sm font-semibold text-primary-dark underline underline-offset-2" disabled={uploading} onClick={()=>{setRoleDraft('');setEditingRole(null);setAllRoleOpen(true);}}>Use one role for everyone</button>}
                </div>}

                {p.warnings.length>0&&<ul className="flex flex-col gap-1 text-xs text-text-secondary">{p.warnings.map((w,i)=><li key={i}>{w}</li>)}</ul>}

                {showColumns&&<div className="flex flex-col gap-3 border-t border-border pt-4">
                    <p className="text-sm text-text-secondary">Open this only if something looks wrong. Every column is kept as a searchable candidate detail either way.</p>
                    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                    {p.columns.map(column=>splits[column.header]?<div className={`${K_LABEL} flex flex-col`} key={column.header}>
                        <span>{column.header} <span className="font-normal text-text-secondary">(split at “{splits[column.header].separator}”)</span></span>
                        {(['before','after'] as const).map((side,i)=><select key={side} aria-label={`${column.header}: part ${side} “${splits[column.header].separator}”`} className={`${K_FIELD} mt-1`} value={splits[column.header].fields[i]??''} onChange={e=>{const f=(e.target.value||null) as SheetField|null;setSplits(sp=>{const cur=sp[column.header];const fields:[SheetField|null,SheetField|null]=i===0?[f,cur.fields[1]]:[cur.fields[0],f];return {...sp,[column.header]:{...cur,fields}};});setReviewDirty(true);}}>
                            <option value="">{side==='before'?'Before':'After'} “{splits[column.header].separator}”: keep as detail</option>
                            {Object.entries(SHEET_FIELDS).map(([value,label])=><option key={value} value={value}>{side==='before'?'Before':'After'}: {label}</option>)}
                        </select>)}
                        <button type="button" className="mt-1 self-start text-xs text-primary-dark underline" disabled={uploading} onClick={()=>{setSplits(sp=>{const next={...sp};delete next[column.header];return next;});setMapping(m=>({...m,[column.header]:null}));setReviewDirty(true);}}>Don’t split this column</button>
                    </div>:<label className={`${K_LABEL} flex flex-col gap-1`} key={column.header}><span className="truncate" title={column.header}>{column.header}</span>
                        <select aria-label={column.header} className={K_FIELD} value={fieldOf(column)??''} onChange={e=>{setMapping(m=>({...m,[column.header]:e.target.value as keyof typeof SHEET_FIELDS || null}));setReviewDirty(true);}}>
                            <option value="">Keep as detail</option>
                            {Object.entries(SHEET_FIELDS).map(([value,label])=><option key={value} value={value}>{label}</option>)}
                        </select>
                    </label>)}
                    </div>
                    <label className={`${K_LABEL} flex items-center gap-2`}>Header row (0 = find it automatically)
                        <input className={`${K_FIELD} w-20`} type="number" min="0" max="100" value={headerRow} onChange={e=>{setHeaderRow(Number(e.target.value));setReviewDirty(true);}} />
                    </label>
                </div>}

                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-5">
                    <button type="button" className={K_BTN} aria-expanded={showColumns} onClick={()=>setShowColumns(v=>!v)}><SlidersHorizontal size={16} aria-hidden="true" />{showColumns?'Hide columns':'Adjust columns'}</button>
                    <div className="flex items-center gap-3">
                        {(uploading||reviewDirty)&&<span className="flex items-center gap-2 text-sm text-text-secondary"><Spinner />Updating…</span>}
                        <button type="button" className={`${K_BTN_PRIMARY} h-11 px-5 text-[15px]`} disabled={uploading || reviewDirty || ready===0} onClick={()=>void upload(review.file,review.mode,true)}>{ready?`Import ${plural(ready,'candidate','candidates')}`:'Nothing to import'}</button>
                    </div>
                </div>
            </section>;})()}

            {uploadError && (
                <p role="alert" className="flex gap-2.5 rounded-xl bg-red-50 px-4 py-3 text-sm text-red-900 ring-1 ring-inset ring-red-200 dark:bg-red-500/15 dark:text-red-100 dark:ring-red-500/30">
                    <CircleAlert className="mt-0.5 h-4 w-4 shrink-0 text-error" aria-hidden />{uploadError}
                </p>
            )}

            {/* Import summary */}
            <AnimatePresence>
                {summary && (
                    <motion.section
                        initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 8 }} transition={{ duration: 0.22, ease: EASE_PATIENT }}
                        className={`${K_CARD} px-4 py-4 sm:p-5`} aria-label="Import summary"
                    >
                        <div className="flex items-start gap-x-3 gap-y-3">
                            <CircleCheck className="mt-0.5 h-5 w-5 shrink-0 text-green-600 dark:text-green-400" aria-hidden />
                            <div className="min-w-0 flex-1">
                                <p className="break-words text-base font-semibold text-text-primary">{summary.sheet.name}</p>
                                <p className="text-sm text-text-secondary">{MODE_LABEL[summary.mode]}</p>
                            </div>
                            <button type="button" onClick={() => setSummary(null)} aria-label="Dismiss summary" className={`${K_ICON_BTN} -mr-1 -mt-1`}>
                                <X className="h-4 w-4" />
                            </button>
                        </div>
                        <dl className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
                            {summaryTiles(summary).map(([label, n]) => (
                                <div key={label} className={`${K_WELL} min-w-0 px-3 py-3`}>
                                    <dd className="text-2xl font-semibold leading-tight tabular-nums text-text-primary">{formatCount(n)}</dd>
                                    <dt className="mt-0.5 text-sm text-text-tertiary">{label}</dt>
                                </div>
                            ))}
                        </dl>
                        <p className="mt-4 text-sm text-text-secondary">
                            The candidates are searchable now. Smart matching finishes on its own in the background; the progress shows in the list below.
                        </p>
                        {summary.candidatesWithResume !== null && (
                            <p className="mt-2 text-sm text-text-secondary">
                                <span className="font-semibold tabular-nums text-text-primary">{formatCount(summary.candidatesWithResume)}</span> of the sheet&rsquo;s candidates
                                {summary.candidatesWithResume === 1 ? ' has' : ' have'} a resume on file (matched by email or phone). The rest show &ldquo;No resume&rdquo; in Search,
                                where the <em>Resume on file</em> filter lists them.
                            </p>
                        )}
                        {summary.rowsAutoFixed > 0 && (
                            <p className="mt-2 text-sm text-text-secondary">
                                <span className="font-semibold tabular-nums text-text-primary">{formatCount(summary.rowsAutoFixed)}</span> more {summary.rowsAutoFixed === 1 ? 'row was' : 'rows were'} fixed automatically (e.g. &ldquo;30 in hand&rdquo; read as ₹30,000; &ldquo;Negotiable&rdquo; kept in the remark).
                            </p>
                        )}
                        {(summary.rowsFlagged > 0 || summary.rowsSkipped > 0 || summary.rowsAutoFixed > 0) && (
                            <button type="button" onClick={() => { setIssues(x => ({ sheet: summary.sheet, key: (x?.key ?? 0) + 1 })); setIssuesOpen(true); }} className={`${K_BTN} mt-3`}>
                                <ListChecks className="h-4 w-4" />{summary.rowsFlagged > 0 ? 'Review flagged rows (AI fix available)' : 'See what was fixed'}
                            </button>
                        )}
                    </motion.section>
                )}
            </AnimatePresence>

            {/* Owner 2026-11-21: Google Sheet / Excel trackers synced on a schedule; their rows land in the sheets below */}
            </div>
            <div hidden={workspace !== 'connections'}>
            <TrackerConnections orgId={orgId} onDataChanged={() => { setNonce(n => n + 1); onDataChanged(); }} />
            </div>

            {/* Sheets list */}
            <section hidden={workspace !== 'library'} className="space-y-3" aria-labelledby="sheets-heading">
                <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-2">
                    <h3 id="sheets-heading" className="text-[15px] font-semibold text-text-primary">{deleted ? 'Deleted sheets' : 'All sheets'}</h3>
                    <Segmented label="Which sheets" value={deleted ? 'deleted' : 'active'} onChange={v => setDeleted(v === 'deleted')} options={[{ value: 'active', label: 'Active' }, { value: 'deleted', label: 'Deleted' }]} />
                </div>

                <div className={`${K_CARD} overflow-hidden`}>
                    {loaded?.error && !loading ? (
                        <div role="alert" className="flex flex-col items-center px-4 py-12 text-center">
                            <CircleAlert className="mb-3 h-8 w-8 text-error" aria-hidden />
                            <p className="max-w-md text-sm text-text-primary">{loaded.error}</p>
                            <button type="button" onClick={reload} className={`${K_BTN} mt-4`}>Try again</button>
                        </div>
                    ) : !loaded?.data && loading ? (
                        <div className="space-y-3 px-4 py-4 sm:p-6">{[0, 1, 2].map(i => <Skeleton key={i} className="h-10 w-full rounded-lg" />)}</div>
                    ) : sheets.length === 0 ? (
                        <EmptyBlock icon={FileSpreadsheet} title={deleted ? 'No deleted sheets' : 'No sheets yet'}>
                            {deleted ? 'Deleted sheets show up here so you can restore them.' : 'Upload your first sourcing sheet above.'}
                        </EmptyBlock>
                    ) : (
                        <div className={`transition-opacity duration-200 ${loading ? 'opacity-60' : ''}`} aria-busy={loading}>
                            {/* Phone: cards */}
                            <ul className="divide-y divide-border md:hidden">
                                {sheets.map(s => (
                                    <li key={s.id} className="space-y-2 px-4 py-3">
                                        <div className="flex items-start gap-x-2 gap-y-2">
                                            <p className="min-w-0 flex-1 break-words font-semibold text-text-primary">{s.name}</p>
                                            <SheetStatus sheet={s} inlineError={false} preparing={!deleted} />
                                        </div>
                                        {s.status === 'failed' && s.error && <p className="break-words text-xs text-text-secondary">{s.error}</p>}
                                        <dl className="grid grid-cols-4 gap-x-2 gap-y-2">
                                            <div><dt className={K_LABEL}>Live</dt><dd className="text-sm font-medium tabular-nums text-text-primary">{formatCount(s.liveRecordCount)}</dd></div>
                                            <div><dt className={K_LABEL}>Flagged</dt><dd className="text-sm font-medium tabular-nums text-text-primary">{formatCount(s.flaggedCount)}</dd></div>
                                            <div><dt className={K_LABEL}>Skipped</dt><dd className="text-sm font-medium tabular-nums text-text-primary">{formatCount(s.skippedCount)}</dd></div>
                                            <div><dt className={K_LABEL}>Uploads</dt><dd className="text-sm font-medium tabular-nums text-text-primary"><Uploads n={s.uploadCount} /></dd></div>
                                        </dl>
                                        <p className="break-words text-xs text-text-tertiary">
                                            {s.uploadedByEmail ?? 'Unknown'}{s.sourceKind ? ` · ${sourceLabel({ kind: s.sourceKind, name: s.sourceName })}` : ''} · <span className="tabular-nums">{formatDate(deleted ? s.deletedAt : s.updatedAt)}</span>
                                        </p>
                                        <div className="flex justify-end gap-x-1 gap-y-1">{actions(s, true)}</div>
                                    </li>
                                ))}
                            </ul>

                            {/* md and up: table */}
                            <div className="hidden overflow-x-auto md:block">
                                <table className={`${K_TABLE} min-w-[980px]`}>
                                    <thead>
                                        <tr>
                                            <th scope="col" className={K_TH}>Sheet</th>
                                            <th scope="col" className={K_TH}>Status</th>
                                            <th scope="col" className={K_TH_R}>Live records</th>
                                            <th scope="col" className={K_TH_R}>Flagged</th>
                                            <th scope="col" className={K_TH_R}>Skipped</th>
                                            <th scope="col" className={K_TH_R}>Uploads</th>
                                            <th scope="col" className={K_TH}>Uploaded by</th>
                                            <th scope="col" className={K_TH}>{deleted ? 'Deleted' : 'Date'}</th>
                                            <th scope="col" className={`${K_TH} sticky right-0 shadow-[-1px_0_0_var(--border)]`}><span className="sr-only">Actions</span></th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {sheets.map(s => (
                                            <tr key={s.id} className={`${K_TR} group`}>
                                                <td className={`${K_TD} max-w-[260px]`}>
                                                    <p className="truncate font-semibold text-text-primary" title={s.name}>{s.name}</p>
                                                    <p className="text-xs tabular-nums text-text-tertiary">{formatCount(s.rowCount)} rows in last upload</p>
                                                </td>
                                                <td className={K_TD}><SheetStatus sheet={s} preparing={!deleted} /></td>
                                                <td className={`${K_TD} text-right font-medium tabular-nums text-text-primary`}>{formatCount(s.liveRecordCount)}</td>
                                                <td className={`${K_TD} text-right font-medium tabular-nums ${s.flaggedCount ? 'text-text-primary' : 'text-text-tertiary'}`}>{formatCount(s.flaggedCount)}</td>
                                                <td className={`${K_TD} text-right font-medium tabular-nums ${s.skippedCount ? 'text-text-primary' : 'text-text-tertiary'}`}>{formatCount(s.skippedCount)}</td>
                                                <td className={`${K_TD} whitespace-nowrap text-right font-medium tabular-nums text-text-primary`}><Uploads n={s.uploadCount} /></td>
                                                <td className={`${K_TD} max-w-[200px] truncate text-text-secondary`} title={s.uploadedByEmail ?? ''}>{s.uploadedByEmail ?? '—'}</td>
                                                <td className={`${K_TD} whitespace-nowrap tabular-nums text-text-secondary`}>{formatDate(deleted ? s.deletedAt : s.updatedAt)}</td>
                                                <td className={`${K_TD} sticky right-0 whitespace-nowrap bg-surface shadow-[-1px_0_0_var(--border)] group-hover:bg-surface-elevated`}><div className="flex justify-end gap-0.5">{actions(s)}</div></td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        </div>
                    )}
                </div>
            </section>

            <UploadConflictModal
                open={conflictOpen}
                conflict={conflict}
                fileName={pendingFile?.name ?? ''}
                busyMode={busyMode}
                onChoose={mode => { if (pendingFile) void upload(pendingFile, mode); }}
                onCancel={() => { setConflictOpen(false); setPendingFile(null); }}
            />

            <IssuesModal orgId={orgId} request={issues} open={issuesOpen} onClose={() => setIssuesOpen(false)} />

            <DeleteSheetDialog
                key={deleteTarget?.key ?? 0}
                sheet={deleteTarget?.sheet ?? null}
                open={deleteOpen}
                busy={deleteBusy}
                onClose={() => setDeleteOpen(false)}
                onMoveToDeleted={() => void doDelete()}
            />

        </div>
    );
}
