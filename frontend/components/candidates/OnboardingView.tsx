'use client';

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { onboardingCasesHref } from './onboarding-href';
import { ClipboardCheck, Plus, X } from 'lucide-react';
import type { OnboardingAction, OnboardingItem, OnboardingRow } from '@/backend/lib/candidates/onboarding';
import { api, qs } from './api';
import { formatDate } from './format';
import {
    EmptyBlock, K_AREA, K_BTN, K_BTN_GHOST, K_BTN_PRIMARY, K_CARD, K_FIELD, K_FORM_LABEL, K_LABEL, K_TABLE,
    K_TABLE_WRAP, K_TD, K_TH, K_TR, K_WELL, Loading, SearchBox, StatusPill, type PillTone,
} from './page-kit';
import { Dialog, Spinner, useUi } from './ui';

const PATH = '/api/candidates/onboarding';
const STAGES = [
    { value: 'offered', label: 'Offered' },
    { value: 'tasks', label: 'Onboarding Tasks' },
    { value: 'status', label: 'Onboarding Status' },
] as const;
type Stage = typeof STAGES[number]['value'];
const KIND = { form: 'Form', document: 'Document', equipment: 'Equipment' } as const;
const ITEM_STATUS = { pending: 'Pending', received: 'Received', verified: 'Verified', rejected: 'Correction needed' } as const;
const ITEM_TONE: Record<OnboardingItem['status'], PillTone> = { pending: 'grey', received: 'blue', verified: 'green', rejected: 'red' };
type Queue = { rows: OnboardingRow[]; canActivate: boolean; canRemove: boolean; today: string; workflowEnabled?:boolean };
type Save = (action: OnboardingAction) => Promise<boolean>;

function stageOf(row: OnboardingRow): Stage {
    return row.cancelled || row.finalized_at ? 'status' : row.started_at ? 'tasks' : 'offered';
}

function blockers(row: OnboardingRow) {
    const pending = row.checklist.filter(i => i.required && i.status !== 'verified');
    return {
        pending,
        joining: !row.joining_date ? 'Set a planned joining date.' : null,
        offer: Boolean(row.candidate_id) && (!row.offer_id || row.offer_status !== 'joined'),
        email: !row.person.email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(row.person.email.trim()),
    };
}

function readyToActivate(row: OnboardingRow) {
    const needs = blockers(row);
    return !needs.pending.length && !needs.joining && !needs.offer && !needs.email;
}

function rowStatus(row: OnboardingRow): { label: string; tone: PillTone } {
    if (row.activated_at) return { label: 'Activated', tone: 'green' };
    if (row.cancelled) return { label: 'Cancelled', tone: 'red' };
    if (row.finalized_at) return readyToActivate(row) ? { label: 'Ready to activate', tone: 'green' }
        : { label: 'In progress', tone: 'amber' };
    if (row.started_at) return { label: 'Setup in progress', tone: 'blue' };
    return { label: row.offer_id ? (row.offer_status === 'joined' ? 'Joined' : 'Offer accepted') : 'Added by HR', tone: 'grey' };
}

export default function OnboardingView({ orgId }: { orgId: string }) {
    const { notify, reportError } = useUi();
    const [queue, setQueue] = useState<Queue | null>(null);
    const [stage, setStage] = useState<Stage>('tasks');
    const [query, setQuery] = useState('');
    const [selected, setSelected] = useState<string | null>(null);
    const [showAdd, setShowAdd] = useState(false);
    const [removal, setRemoval] = useState<OnboardingRow | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [reload, setReload] = useState(0);
    const panel = useRef<HTMLElement>(null);
    const rows = queue?.rows ?? [];
    const search = query.trim().toLowerCase();
    const matching = rows.filter(row => [row.person.name, row.person.role, row.person.department]
        .some(value => value?.toLowerCase().includes(search)));
    const visible = matching.filter(row => stageOf(row) === stage);
    const current = visible.find(r => r.id === selected);

    useEffect(() => {
        const controller = new AbortController();
        void api<Queue>(PATH + qs({ orgId }), { signal: controller.signal }).then(result => {
            if (controller.signal.aborted) return;
            if (result.ok) { setQueue(result.data); setError(''); }
            else { setError(result.error); if (result.noAccess) reportError(result); }
        });
        return () => controller.abort();
    }, [orgId, reload, reportError]);

    useEffect(() => {
        if (current?.id && !window.matchMedia('(min-width: 1280px)').matches) panel.current?.scrollIntoView({ block: 'nearest' });
    }, [current?.id]);

    const save: Save = async action => {
        if (busy) return false;
        setBusy(true);
        setError('');
        const result = await api<{ row: OnboardingRow }>(PATH, { json: { orgId, ...action } });
        setBusy(false);
        if (!result.ok) { setError(result.error); notify(result.error, 'error'); return false; }
        const row = result.data.row;
        if (action.action === 'start' || action.action === 'add') {
            setStage(stageOf(row));
            if (action.action === 'add') { setQuery(''); setShowAdd(false); }
            setSelected(action.action === 'start' ? row.id : null);
        } else if (action.action === 'setup' && action.finalize) {
            setStage('status');
        }
        setQueue(previous => previous && { ...previous, rows: [
            ...(previous.rows.some(r => r.id === row.id) ? [] : [row]),
            ...previous.rows.filter(r => action.action !== 'start' || !action.offerId || r.offer_id !== action.offerId || r.id === row.id)
                .map(r => r.id === row.id ? row : r),
        ] });
        if (action.action === 'setup') notify(action.finalize ? 'Setup finalized.' : 'Draft saved.', 'success');
        if (action.action === 'remind') notify('Reminder sent.', 'success');
        if (action.action === 'activate') notify('Employee activated in the directory.', 'success');
        return true;
    };

    async function remove() {
        if (!removal || busy) return;
        setBusy(true);
        const result = await api<{ removed: number }>(PATH, { json: { orgId, action: 'remove', id: removal.id } });
        setBusy(false);
        if (!result.ok) { notify(result.error, 'error'); return; }
        setQueue(previous => previous && { ...previous, rows: previous.rows.filter(row => row.id !== removal.id) });
        setSelected(null);
        setRemoval(null);
        setReload(n => n + 1);
        notify('Removed from onboarding.', 'success');
    }

    return <div className="space-y-4 pb-16 md:pb-0">
        <ol aria-label="Onboarding stages" className={`${K_CARD} flex items-start gap-x-2 px-3 py-3 sm:items-center sm:gap-x-4 sm:px-4`}>
            {STAGES.map(({ value, label }, index) => {
                const active = stage === value;
                return <li key={value} className="relative flex min-w-0 flex-1 items-center gap-x-3 sm:last:flex-none">
                    <button type="button" aria-current={active ? 'step' : undefined} disabled={busy}
                        className={`relative z-10 flex min-h-10 w-full min-w-0 flex-col items-center gap-x-2 gap-y-1 rounded-lg px-1 text-sm focus-visible:outline-2 focus-visible:outline-primary sm:w-auto sm:flex-row sm:px-0 ${active ? 'font-semibold text-primary' : 'font-medium text-text-secondary hover:text-text-primary'}`}
                        onClick={() => { setStage(value); setSelected(null); }}>
                        <span aria-hidden className={`grid h-7 w-7 shrink-0 place-items-center rounded-full text-xs font-bold ${active ? 'bg-primary text-white' : 'border border-border bg-surface-elevated text-text-secondary'}`}>{index + 1}</span>
                        <span className="text-center sm:text-left">{label}</span>
                    </button>
                    {index < STAGES.length - 1 && <span aria-hidden className="absolute left-1/2 -right-1/2 top-3.5 h-px bg-border sm:static sm:flex-1" />}
                </li>;
            })}
        </ol>
        {error && <div role="alert" className={`${K_CARD} flex flex-wrap items-center justify-between gap-x-3 px-4 py-3 text-sm text-error`}>
            <span>{error}</span><button type="button" className={K_BTN_GHOST} disabled={busy} onClick={() => setReload(n => n + 1)}>Refresh cases</button>
        </div>}
        {queue ? <>
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
                <SearchBox value={query} onChange={setQuery} placeholder="Search by name, role or department" label="Search onboarding candidates" className="w-full max-w-sm" />
                {queue.workflowEnabled && <Link className={K_BTN_PRIMARY} href={onboardingCasesHref()}>Open onboarding cases</Link>}
                {!queue.workflowEnabled && stage !== 'status' && <button type="button" className={K_BTN_PRIMARY} disabled={busy} onClick={() => setShowAdd(true)}>
                    <Plus className="h-4 w-4" aria-hidden /> Add candidate
                </button>}
            </div>
            <div className={current ? 'grid min-w-0 items-start gap-x-4 gap-y-4 xl:grid-cols-[minmax(0,1fr)_minmax(22rem,27rem)]' : undefined}>
                <div className={`${K_CARD} min-w-0 overflow-hidden`}>
                    {visible.length === 0 ? <EmptyBlock icon={ClipboardCheck} title={search ? 'No matching candidates' : 'No candidates in this stage'}>
                        {search ? 'Try another name, role or department.' : stage === 'offered' ? 'Start a manual hire here or retry a pending offer handover.' : stage === 'tasks' ? 'Accepted offers appear here for checklist setup.' : 'Finalize setup to track the candidate’s checklist here.'}
                    </EmptyBlock> : <div className={K_TABLE_WRAP}>
                        <table className={K_TABLE} aria-label={`${STAGES.find(s => s.value === stage)?.label} candidates`}>
                            <thead><tr><th scope="col" className={K_TH}>Candidate</th><th scope="col" className={`${K_TH} hidden lg:table-cell`}>Joining date</th>
                                <th scope="col" className={`${K_TH} hidden lg:table-cell`}>Status</th><th scope="col" className={K_TH}>Next action</th></tr></thead>
                            <tbody>{visible.map(row => {
                                const state = rowStatus(row);
                                const documents = row.checklist.filter(i => i.kind === 'document');
                                const progress = stage === 'status' && documents.length > 0 && <div className="mt-1 text-xs text-text-secondary">
                                    {documents.filter(i => i.status === 'verified').length} of {documents.length} documents verified
                                </div>;
                                return <tr key={row.id} className={`${K_TR} ${row.id === current?.id ? 'bg-surface-elevated/70' : ''}`}>
                                    <td className={K_TD}><div className="font-semibold text-text-primary">{row.person.name || 'Candidate'}</div>
                                        <div className="break-words text-xs text-text-secondary">{[row.person.role, row.person.department].filter(Boolean).join(' · ')}</div>
                                        <div className="mt-1.5 space-y-1 lg:hidden">
                                            {row.joining_date && <p className="text-xs text-text-secondary">Joining {formatDate(row.joining_date)}</p>}
                                            <StatusPill tone={state.tone}>{state.label}</StatusPill>
                                            {progress}
                                        </div>
                                    </td>
                                    <td className={`${K_TD} hidden whitespace-nowrap lg:table-cell`}>{formatDate(row.joining_date)}</td>
                                    <td className={`${K_TD} hidden lg:table-cell`}>
                                        <StatusPill tone={state.tone}>{state.label}</StatusPill>
                                        {progress}
                                    </td>
                                    <td className={K_TD}><div className="flex flex-wrap gap-1.5">{row.managed ? <Link className={K_BTN} href={onboardingCasesHref({ case: row.id })}>Open case</Link> : stage === 'offered'
                                        ? <button type="button" className={`${K_BTN_PRIMARY} whitespace-nowrap`} disabled={busy} onClick={() => void save(row.offer_id
                                            ? { action: 'start', offerId: row.offer_id } : { action: 'start', id: row.id })}>Start onboarding</button>
                                        : <button type="button" className={`${K_BTN} whitespace-nowrap`} disabled={busy} aria-pressed={row.id === selected}
                                            onClick={() => setSelected(row.id)}>{stage === 'tasks' ? 'Set up tasks' : 'Review status'}</button>}
                                        {queue.canRemove && !row.managed && <button type="button" className={K_BTN_GHOST} disabled={busy} onClick={() => setRemoval(row)}
                                            aria-label={`Remove ${row.person.name} from onboarding`}>Remove</button>}
                                    </div></td>
                                </tr>;
                            })}</tbody>
                        </table>
                    </div>}
                </div>
                {current && <aside ref={panel} className={`${K_CARD} min-w-0 space-y-4 px-4 py-4`} aria-label={`Onboarding for ${current.person.name}`}>
                    <div className="flex items-start justify-between gap-x-2">
                        <div className="min-w-0"><h2 className="break-words text-base font-semibold">{current.person.name}</h2>
                            {current.person.email && <p className="break-words text-sm text-text-secondary">{current.person.email}</p>}</div>
                        <button type="button" disabled={busy} className={K_BTN_GHOST} onClick={() => setSelected(null)} aria-label="Close candidate details">
                            <X className="h-4 w-4" aria-hidden />
                        </button>
                    </div>
                    {stage === 'tasks'
                        ? <Setup key={`${current.id}:${current.revision}:${current.joining_date}`} row={current} busy={busy} save={save} />
                        : <Status key={current.id} orgId={orgId} row={current} today={queue.today} canActivate={queue.canActivate} workflowEnabled={queue.workflowEnabled} busy={busy} save={save} reload={() => setReload(n => n+1)} />}
                </aside>}
            </div>
        </> : !error && <Loading>Loading onboarding</Loading>}
        {showAdd && <AddCandidate save={save} busy={busy} onClose={() => setShowAdd(false)} />}
        {removal && <Dialog open onClose={() => { if (!busy) setRemoval(null); }} labelId="onboarding-removal-title" size="sm"
            title={`Remove ${removal.person.name} from onboarding?`}
            description="This archives their onboarding entry. Their candidate profile, offer, and employee record are kept."
            footer={<><button type="button" className={K_BTN} disabled={busy} onClick={() => setRemoval(null)}>Cancel</button>
                <button type="button" className={K_BTN_PRIMARY} disabled={busy} onClick={() => void remove()}>
                    {busy && <Spinner />}Remove from onboarding
                </button></>} />}
    </div>;
}

function AddCandidate({ save, busy, onClose }: { save: Save; busy: boolean; onClose: () => void }) {
    const fields = [
        { key: 'name', label: 'Full name', required: true }, { key: 'email', label: 'Email', required: true, type: 'email' },
        { key: 'role', label: 'Role', required: true }, { key: 'department', label: 'Department' },
        { key: 'location', label: 'Location' }, { key: 'phone', label: 'Phone', type: 'tel' },
        { key: 'joiningDate', label: 'Joining date', type: 'date' },
    ];
    return <Dialog open onClose={() => { if (!busy) onClose(); }} title="Add candidate" labelId="onboarding-add-title"
        footer={<><button type="button" disabled={busy} className={K_BTN} onClick={onClose}>Cancel</button>
            <button type="submit" form="onboarding-add-form" disabled={busy} className={K_BTN_PRIMARY}>{busy && <Spinner />}Add candidate</button></>}>
        <form id="onboarding-add-form" className="grid gap-x-3 gap-y-3 sm:grid-cols-2" onSubmit={e => {
            e.preventDefault();
            const form = new FormData(e.currentTarget);
            const field = (key: string) => String(form.get(key) ?? '');
            void save({
                action: 'add', person: { name: field('name'), email: field('email'), role: field('role'), department: field('department'),
                    location: field('location'), phone: field('phone') }, joiningDate: field('joiningDate') || null,
            });
        }}>
            {fields.map(field => <label key={field.key} className="grid min-w-0 gap-y-1">
                <span className={K_LABEL}>{field.label}</span>
                <input className={`${K_FIELD} min-w-0`} name={field.key} type={field.type ?? 'text'} required={field.required}
                    maxLength={field.key === 'email' ? 254 : field.key === 'phone' ? 40 : 160} disabled={busy} />
            </label>)}
        </form>
    </Dialog>;
}

function Setup({ row, busy, save }: { row: OnboardingRow; busy: boolean; save: Save }) {
    const [joiningDate, setDate] = useState(row.joining_date ?? '');
    const [reason, setReason] = useState('');
    const [items, setItems] = useState(row.checklist.map(({ id, kind, label, required, appointmentLetter }) => ({ id, kind, label, required, appointmentLetter })));
    const changedOfferDate = Boolean(row.offer_id && joiningDate !== (row.joining_date ?? ''));
    const update = (id: string, fields: Partial<typeof items[number]>) => setItems(previous => previous.map(i => i.id === id ? { ...i, ...fields } : i));
    return <form className="space-y-4" onSubmit={e => {
        e.preventDefault();
        const submitter = (e.nativeEvent as SubmitEvent).submitter;
        void save({
            action: 'setup', id: row.id, revision: row.revision, joiningDate: joiningDate || null, previousJoiningDate: row.joining_date,
            reason, items, finalize: submitter?.getAttribute('value') === 'finalize',
        });
    }}>
        <label className="grid gap-y-1"><span className={K_LABEL}>Joining date</span>
            <input className={K_FIELD} type="date" value={joiningDate} disabled={busy || row.offer_status === 'joined'} onChange={e => setDate(e.target.value)} />
        </label>
        {changedOfferDate && <label className="grid gap-y-1"><span className={K_LABEL}>Reason for changing the offer date</span>
            <textarea rows={4} className={K_FIELD} required maxLength={1000} disabled={busy} value={reason} onChange={e => setReason(e.target.value)} />
        </label>}
        <fieldset className="space-y-2" disabled={busy}>
            <legend className={K_FORM_LABEL}>Checklist</legend>
            <label className="grid gap-y-1"><span className={K_LABEL}>Add documents by employment type</span>
                <select className={K_FIELD} value="" onChange={e => {
                    const type = e.target.value;
                    const basics = ['Photograph','Identity and address proof','PAN','Bank proof','Signed appointment letter'];
                    const labels = [...basics,'Educational certificates',...(type === 'intern' ? [] : ["Previous employer’s relieving letter",'Last three salary slips','Provident fund member details'])];
                    const additions = labels.filter(label => !items.some(i => i.label === label)).map(label => ({
                        id: crypto.randomUUID(), kind:'document' as const, label, required:type !== 'contract' || basics.includes(label),
                        appointmentLetter:label === 'Signed appointment letter' ? true as const : undefined,
                    }));
                    if (items.length + additions.length <= 30) setItems([...items,...additions]);
                }}>
                    <option value="" disabled>Choose an employment type</option><option value="onroll">On-roll</option>
                    <option value="intern">Intern</option><option value="contract">Contract</option>
                </select>
            </label>
            {items.length === 0 && <p className="text-sm text-text-secondary">Add the forms, documents and equipment this hire needs.</p>}
            {items.map((item, index) => <div key={item.id} className={`${K_WELL} space-y-2 px-3 py-2`}>
                <div className="flex gap-x-2">
                    <input className={`${K_FIELD} min-w-0 flex-1`} aria-label={`Item ${index + 1} name`} maxLength={120} required placeholder="Item name"
                        value={item.label} onChange={e => update(item.id, { label: e.target.value })} />
                    <button type="button" className={K_BTN_GHOST} aria-label={`Remove item ${index + 1}`}
                        onClick={() => setItems(previous => previous.filter(i => i.id !== item.id))}><X className="h-4 w-4" aria-hidden /></button>
                </div>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <select className={K_FIELD} aria-label={`Item ${index + 1} type`} value={item.kind}
                        onChange={e => update(item.id, { kind: e.target.value as OnboardingItem['kind'], appointmentLetter:undefined })}>
                        {Object.entries(KIND).map(([kind, label]) => <option key={kind} value={kind}>{label}</option>)}
                    </select>
                    <label className="inline-flex items-center gap-x-2 text-sm">
                        <input type="checkbox" checked={item.required} onChange={e => update(item.id, { required: e.target.checked })} />Required
                    </label>
                </div>
                {item.kind === 'document' && <label className="inline-flex items-center gap-x-2 text-sm">
                    <input type="checkbox" checked={!!item.appointmentLetter} onChange={e=>update(item.id,{appointmentLetter:e.target.checked || undefined})} />
                    HR supplies an appointment letter for signature
                </label>}
            </div>)}
            <button type="button" className={K_BTN} disabled={items.length >= 30} onClick={() => setItems(previous => [
                ...previous, { id: crypto.randomUUID(), kind: 'document', label: '', required: true, appointmentLetter:undefined },
            ])}><Plus className="h-4 w-4" aria-hidden />Add item</button>
        </fieldset>
        {!joiningDate && <p className="text-xs text-text-secondary">Set a joining date to finalize setup.</p>}
        <div className="flex flex-wrap gap-2">
            <button type="submit" className={K_BTN} disabled={busy}>Save draft</button>
            <button type="submit" value="finalize" className={K_BTN_PRIMARY} disabled={busy || !joiningDate}>Finalize setup</button>
        </div>
    </form>;
}

function Status({ orgId, row, today, canActivate, workflowEnabled, busy, save, reload }: {
    orgId: string; row: OnboardingRow; today: string; canActivate: boolean; workflowEnabled?:boolean; busy: boolean; save: Save; reload:()=>void;
}) {
    const [correction, setCorrection] = useState<OnboardingItem | null>(null);
    const [note, setNote] = useState('');
    const [confirm, setConfirm] = useState<'activate' | 'remind' | null>(null);
    const [actualDate, setActualDate] = useState('');
    const [fileMessage,setFileMessage] = useState('');
    const [uploading,setUploading] = useState(false);
    const filePath = (itemId:string) => PATH + '/documents' + qs({orgId,caseId:row.id,itemId});
    async function uploadLetter(itemId:string,file:File) {
        setUploading(true);
        try {
            if (!file.size || file.size>3*1024*1024) throw new Error('Choose a PDF up to 3 MB.');
            const response = await fetch(filePath(itemId),{method:'PUT',body:file});
            if (!response.ok) throw new Error((await response.json()).error || 'Upload failed.');
            setFileMessage('Appointment letter available to the candidate.');
            reload();
        } catch (error) {setFileMessage(error instanceof Error ? error.message : 'Upload failed.');}
        finally {setUploading(false);}
    }
    const status = rowStatus(row);
    const needs = blockers(row);
    const closed = row.cancelled || Boolean(row.activated_at);
    const caseVersion = { id: row.id, revision: row.revision };
    const review = (itemId: string, next: OnboardingItem['status'], reviewNote?: string) =>
        save({ action: 'review', ...caseVersion, itemId, status: next, note: reviewNote });
    const owesItems = row.checklist.some(i => i.kind !== 'equipment' && ['pending', 'rejected'].includes(i.status));

    return <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <StatusPill tone={status.tone}>{status.label}</StatusPill><span className="text-sm text-text-secondary">Planned joining {formatDate(row.joining_date)}</span>
            {row.actual_joining_date && <span className="text-sm text-text-secondary">Joined {formatDate(row.actual_joining_date)}</span>}
        </div>
        {fileMessage && <p role="status">{fileMessage}</p>}
        {row.checklist.length > 0 && <ul className="space-y-2" aria-label="Onboarding checklist">{row.checklist.map(item => <li key={item.id} className={`${K_WELL} space-y-2 px-3 py-2.5`}>
            <div className="flex flex-wrap items-start justify-between gap-x-2 gap-y-1">
                <div className="min-w-0"><p className="break-words text-sm font-semibold">{item.label}</p>
                    <p className="text-xs text-text-secondary">{KIND[item.kind]} · {item.required ? 'Required' : 'Optional'}</p></div>
                <StatusPill tone={ITEM_TONE[item.status]}>{item.kind === 'equipment' && item.status === 'verified' ? 'Ready' : ITEM_STATUS[item.status]}</StatusPill>
            </div>
            {item.note && <p className="break-words text-sm text-text-secondary">{item.note}</p>}
            {item.hasSubmission && row.canReadDocuments && <a className={K_BTN} href={filePath(item.id)} download>Download submission</a>}
            {!closed && row.canReviewDocuments && item.appointmentLetter && ['pending','rejected'].includes(item.status) && <label className="grid gap-y-1">
                <span className={K_LABEL}>{item.hasOriginal ? 'Replace appointment PDF' : 'Supply appointment PDF for signature'}</span>
                <input type="file" accept="application/pdf" disabled={uploading || busy} onChange={e=>{
                    const file = e.currentTarget.files?.[0]; e.currentTarget.value=''; if (file) void uploadLetter(item.id,file);
                }} />
            </label>}
            {!closed && (!row.portal_enabled || item.kind !== 'document' || (row.canReviewDocuments && item.hasSubmission && item.status !== 'rejected')) && <div className="flex flex-wrap gap-2">
                {item.kind === 'equipment' ? <button type="button" className={K_BTN} disabled={busy}
                    onClick={() => void review(item.id, item.status === 'verified' ? 'pending' : 'verified')}>{item.status === 'verified' ? 'Mark pending' : 'Mark ready'}</button>
                    : item.status === 'pending' || item.status === 'rejected' ? <button type="button" className={K_BTN} disabled={busy}
                        onClick={() => void review(item.id, 'received')}>Mark received</button> : <>
                        {item.status === 'received' && <button type="button" className={K_BTN} disabled={busy} onClick={() => void review(item.id, 'verified')}>Verify</button>}
                        <button type="button" className={K_BTN_GHOST} disabled={busy} onClick={() => { setNote(''); setCorrection(item); }}>Request correction</button>
                    </>}
            </div>}
        </li>)}</ul>}
        {!closed && <>
            {!readyToActivate(row) && <ul className="space-y-1 text-sm text-text-secondary" aria-label="Activation requirements">
                {needs.pending.length > 0 && <li>Still required: {needs.pending.map(i => i.label).join(', ')}.</li>}
                {needs.joining && <li>{needs.joining}</li>}
                {needs.offer && <li>Record the joining outcome in <Link className="font-medium text-primary underline" href={`/${orgId}/recruitment?view=offers`}>Offers</Link>.</li>}
                {needs.email && <li>Add a valid email to the candidate record.</li>}
            </ul>}
            {!canActivate && <p className="text-xs text-text-secondary">HR Operations confirms the actual joining date.</p>}
            <div className="flex flex-wrap gap-2">
                {owesItems && row.person.email && !row.contact_blocked && <button type="button" className={K_BTN} disabled={busy} onClick={() => setConfirm('remind')}>Send reminder</button>}
                {workflowEnabled ? <Link className={K_BTN_PRIMARY} href={onboardingCasesHref({ legacy: row.id })}>Continue joining case</Link> : <button type="button" className={K_BTN_PRIMARY} disabled={busy || !canActivate || !readyToActivate(row)}
                    onClick={() => setConfirm('activate')}>Activate employee</button>}
            </div>
        </>}
        {correction && <Dialog open onClose={() => { if (!busy) setCorrection(null); }} title="Request correction" labelId="onboarding-correction-title"
            description={correction.label}
            footer={<button type="submit" form="onboarding-correction-form" className={K_BTN_PRIMARY} disabled={busy || !note.trim()}>Save correction request</button>}>
            <form id="onboarding-correction-form" onSubmit={async e => { e.preventDefault(); if (await review(correction.id, 'rejected', note)) setCorrection(null); }}>
                <label className="grid gap-y-1"><span className={K_LABEL}>What needs to be corrected?</span>
                    <textarea className={K_AREA} rows={3} required maxLength={500} disabled={busy} value={note} onChange={e => setNote(e.target.value)} />
                </label>
            </form>
        </Dialog>}
        {confirm && <Dialog open onClose={() => { if (!busy) setConfirm(null); }} title={confirm === 'activate' ? 'Activate employee?' : 'Send onboarding reminder?'}
            labelId="onboarding-confirm-title"
            description={confirm === 'activate' ? `${row.person.name} will appear as active in Employee Directory.` : `Email the outstanding forms and documents to ${row.person.email}.`}
            footer={<><button type="button" className={K_BTN} disabled={busy} onClick={() => setConfirm(null)}>Cancel</button>
                <button type="button" className={K_BTN_PRIMARY} disabled={busy || (confirm === 'activate' && (!actualDate || actualDate > today))}
                    onClick={async () => { if (await save(confirm === 'activate'
                        ? { action: 'activate', actualJoiningDate: actualDate, ...caseVersion }
                        : { action: 'remind', ...caseVersion })) setConfirm(null); }}>
                    {busy && <Spinner />}{confirm === 'activate' ? 'Confirm activation' : 'Send email'}
                </button></>}>
            {confirm === 'activate' && <div className="grid gap-1">
                <label className={K_LABEL} htmlFor="actual-joining-date">Actual joining date</label>
                <input id="actual-joining-date" aria-describedby="payroll-date-help" type="date" className={K_FIELD} required max={today} value={actualDate} onChange={e => setActualDate(e.target.value)} />
                <span id="payroll-date-help" className="text-xs text-text-secondary">Payroll uses the date the employee started work.</span>
            </div>}
        </Dialog>}
    </div>;
}
