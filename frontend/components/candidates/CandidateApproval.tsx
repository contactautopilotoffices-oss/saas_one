'use client';

import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { AlertTriangle, Calculator, CalendarClock, ClipboardList, FileCheck2, Handshake, History, ShieldCheck, X, type LucideIcon } from 'lucide-react';
import { fillTemplate, type OutreachTemplate } from '@/backend/lib/candidates/outreach-settings';
import { APPROVAL_FIELDS, APPROVAL_MONEY_FIELDS, APPROVAL_PERCENT_FIELDS, canPrepareLoi, DEFAULT_APPROVAL_FORM, monthlyCtc, salaryHike, type ApprovalDetails, type ApprovalFormField, type ApprovalPosition } from '@/backend/lib/candidates/candidate-approval-types';
import { approvedPayIssue, ctcTotals, CTC_BONUSES, ctcSnapshot, DEFAULT_CTC_FORM, type CtcField } from '@/backend/lib/candidates/ctc-calculator';
import type { approvalLetter } from '@/backend/lib/candidates/candidate-approval';
import { OFFER_STATUS_LABELS, type CandidateRecord } from '@/backend/lib/candidates/types';
import { api, qs } from './api';
import { formatDateTime } from './format';
import { ReadMore } from './CandidateOverview';
import { SalaryCalculator, SalaryTotals, salaryCalculation, salaryDraft, salaryMoney } from './SalaryCalculator';
import { BTN_GHOST, BTN_PRIMARY, BTN_SECONDARY, CARD, INPUT, LABEL, Tag, useUi } from './ui';

type Workflow = { positions: ApprovalPosition[]; offerEmail?: OutreachTemplate; company?: string; fields?: ApprovalFormField[]; ctcFields?: CtcField[] };
type Step = 'request' | 'calculate' | 'loi';
const PATH = '/api/candidates/approval-workflow';
const REVIEW = { draft: 'Sent after the candidate accepts the LOI', pending: 'Awaiting approval', approved: 'Approved', rejected: 'Rejected', changes: 'Changes requested' };
const meetingTime = (iso: string) => new Date(iso).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' });

export default function CandidateApproval({ orgId, record, nonce, activePosition, activeStage, onChanged }: {
    orgId: string; record: CandidateRecord; nonce: number; activePosition?: string; activeStage?: string; onChanged: () => void;
}) {
    const { notify } = useUi();
    const [data, setData] = useState<Workflow | null>(null);
    const [error, setError] = useState('');
    const [version, setVersion] = useState(0);
    const [chosenPosition, setChosenPosition] = useState('');
    const [open, setOpen] = useState<{ memberId: string; step: Step } | null>(null);
    const refreshBoard = useRef(onChanged);
    useEffect(() => { refreshBoard.current = onChanged; }, [onChanged]);
    useEffect(() => {
        const controller = new AbortController();
        let reading = false;
        let lastStage = activeStage;
        async function read() {
            if (reading || document.visibilityState === 'hidden') return;
            reading = true;
            const result = await api<Workflow>(`${PATH}${qs({ orgId, candidateId: record.candidateId })}`, { signal: controller.signal });
            reading = false;
            if (controller.signal.aborted) return;
            if (result.ok) {
                if (!Array.isArray(result.data.positions)) return;
                setData(result.data);
                setError('');
                const stage = result.data.positions.find(p => p.positionId === activePosition)?.stage;
                if (stage && stage !== lastStage) { lastStage = stage; refreshBoard.current(); }
            } else setError(result.error);
        }
        void read();
        window.addEventListener('focus', read);
        document.addEventListener('visibilitychange', read);
        const timer = window.setInterval(read, 20_000);
        return () => { controller.abort(); window.clearInterval(timer); window.removeEventListener('focus', read); document.removeEventListener('visibilitychange', read); };
    }, [orgId, record.candidateId, nonce, version, activePosition, activeStage]);

    const [moving, setMoving] = useState<string | null>(null);
    async function complete(p: ApprovalPosition) {
        setMoving(p.memberId);
        const result = await api(`/api/candidates/positions/${p.positionId}/members/${p.memberId}`, { method: 'PATCH', json: { orgId, stage: 'salary_completed', expectedStage: 'salary_pending' } });
        setMoving(null);
        setVersion(n => n + 1);
        if (result.ok) { notify('Salary discussion completed.', 'success'); onChanged(); }
        else notify(result.error, 'error');
    }
    const position = data?.positions.find(p => p.positionId === chosenPosition)
        ?? data?.positions.find(p => p.positionId === activePosition) ?? data?.positions[0];
    return <section aria-label="Approval & Offer" className="space-y-4">
        <div className="overflow-hidden rounded-[24px] border border-primary/20 bg-surface shadow-[var(--w-shadow)]">
            <header className="flex flex-wrap items-center gap-3 border-b border-primary/20 bg-primary/5 px-4 py-5 @lg:px-6">
                <span className="grid size-12 shrink-0 place-items-center rounded-2xl bg-primary/10 text-primary-dark"><Handshake className="size-6" aria-hidden /></span>
                <div className="min-w-0 flex-1">
                    <h3 className="font-display text-xl font-bold tracking-tight text-text-primary">Approval &amp; Offer</h3>
                    {position && <p className="mt-1 break-words text-sm font-medium text-text-secondary">{position.title}</p>}
                </div>
                {position && <Tag tone={['approval_granted', 'salary_completed', 'offer', 'joined'].includes(position.stage) ? 'success' : position.stage.includes('reject') ? 'warn' : 'neutral'}>{position.stageName}</Tag>}
            </header>
            {error ? <p role="alert" className="p-4 text-sm text-error">{error}</p> : !data ? <p role="status" className="p-4 text-sm text-text-secondary">Loading approval and offer details…</p>
                : !position ? <p className="p-4 text-sm text-text-secondary">Add this candidate to a position to start the approval and offer workflow.</p> : null}
            {position && data && data.positions.length > 1 && <label className="flex flex-wrap items-center gap-2 px-4 pt-4 @lg:px-6"><span className={LABEL}>Position</span>
                <select className={`${INPUT} min-w-0 flex-1`} value={position.positionId} onChange={e => { setChosenPosition(e.target.value); setOpen(null); }}>
                    {data.positions.map(p => <option key={p.memberId} value={p.positionId}>{p.title}</option>)}
                </select></label>}
        {data && position && [position].map(p => {
            const packet = p.packet;
            const savedDraft = packet?.salaryDraft;
            // Owner 2026-12-08: salary discussion → LOI → HOD approval. A draft packet has no approved amounts to match yet.
            const payIssue = savedDraft && packet.state === 'approved' ? approvedPayIssue(packet.details, ctcTotals(savedDraft.lines)) : '';
            const salaryStage = ['salary_pending', 'salary_completed'].includes(p.stage);
            const canEdit = (salaryStage || p.stage === 'approval_granted' && packet?.state === 'approved')
                && (!p.loi || !['released', 'accepted', 'joined'].includes(p.loi.status));
            const action = p.stage === 'pending_approval' ? 'request'
                : canPrepareLoi(p.stage, packet?.state) && (!p.loi || ['approved', 'pending', 'rejected', 'withdrawn'].includes(p.loi.status)) ? 'loi' : null;
            const actionLabel = action === 'request' ? packet?.state === 'changes' || packet?.state === 'rejected' ? 'Revise and resend approval' : packet?.state === 'pending' ? 'Resend approval request' : 'Request approval'
                : p.stage === 'approval_granted' ? 'Preview and send LOI' : 'Preview LOI and annexure';
            const needsChanges = packet?.state === 'changes';
            return <article key={p.memberId} className="space-y-4 p-4 @lg:p-6">
                {needsChanges && <section aria-label="Approval changes requested" className="flex flex-wrap items-center gap-3 rounded-xl border border-warning/30 bg-warning/10 p-3 text-sm">
                    <AlertTriangle className="size-5 shrink-0 text-amber-700 dark:text-amber-300" aria-hidden />
                    <div className="min-w-0 flex-1">
                        <p className="font-semibold">Approval changes requested</p>
                        {packet.reviewReason && <ReadMore label="the reviewer’s response" text={packet.reviewReason} />}
                    </div>
                    {action === 'request' && <button type="button" className={BTN_PRIMARY} onClick={() => setOpen({ memberId: p.memberId, step: 'request' })}>{actionLabel}</button>}
                </section>}
                <dl className="grid gap-3 @lg:grid-cols-2">
                    <ApprovalTile icon={ClipboardList} label="Department HOD">
                        <HodName position={p} />
                    </ApprovalTile>
                    <ApprovalTile icon={Calculator} label="Salary calculation">
                        <span>{savedDraft ? 'Saved' : packet?.breakup ? 'Shared earlier' : salaryStage ? 'Open the CTC calculator' : 'At Salary Discussion'}</span>
                        {savedDraft && <small>{formatDateTime(savedDraft.savedAt)}</small>}
                    </ApprovalTile>
                    <ApprovalTile icon={FileCheck2} label="LOI status">
                        <span>{p.loi?.status === 'approved' ? 'Ready to send' : p.loi?.status === 'accepted' ? 'Accepted' : p.loi ? OFFER_STATUS_LABELS[p.loi.status] : 'Awaiting LOI'}</span>
                        {p.loi?.reason && <ReadMore label="the LOI response" text={p.loi.reason} />}
                    </ApprovalTile>
                    <ApprovalTile icon={ShieldCheck} label="Candidate approval">
                        <span>{p.requiresResend ? 'Resend approval to the current department HOD.' : packet ? REVIEW[packet.state] : 'Awaiting request'}</span>
                        {!p.requiresResend && packet?.reviewer && <small>{packet.reviewer}{packet.reviewedAt && ` · ${formatDateTime(packet.reviewedAt)}`}</small>}
                        {!needsChanges && packet?.reviewReason && <ReadMore label="the reviewer’s response" text={packet.reviewReason} />}
                    </ApprovalTile>
                </dl>
                {packet?.meetingUrl && <p className="flex flex-wrap items-center gap-2 rounded-xl border border-border-subtle bg-surface-elevated p-3 text-sm">
                    <CalendarClock className="size-4 text-primary" aria-hidden />
                    {packet.meetingAt && <span>{meetingTime(packet.meetingAt)} IST</span>}
                    <a href={packet.meetingUrl} className={BTN_PRIMARY} target="_blank" rel="noreferrer">Join salary discussion</a>
                </p>}
                {payIssue && <p role="alert" className="text-sm text-error">{payIssue} Edit the salary draft to continue.</p>}
                {savedDraft ? <div className="space-y-2">
                    <p className="text-sm font-medium">Salary draft saved · {formatDateTime(savedDraft.savedAt)}</p><SalaryTotals lines={savedDraft.lines} />
                </div> : packet?.breakup && ctcSnapshot(packet.breakup) && <SalaryTotals lines={packet.breakup} />}
                {p.offerLetter && (p.stage === 'offer' || p.offerLetter.fileName) && <OfferLetterUpload orgId={orgId} letter={p.offerLetter} record={record} role={p.title} template={data?.offerEmail} company={data?.company}
                    canUpload={p.stage === 'offer' && p.loi?.status === 'accepted'} onUploaded={() => setVersion(n => n + 1)} />}
                {!!p.responses?.length && <details className="rounded-xl border border-border-subtle px-3 py-2.5 text-sm"><summary className="cursor-pointer font-semibold"><History className="mr-2 inline size-4 align-text-bottom text-primary" aria-hidden />Response history</summary>
                    <ul className="ml-2 mt-3 space-y-3 border-l border-primary/20 pl-3">{p.responses.map(reply => <li key={reply.id}>
                        <p>{reply.message}{reply.byName && ` · ${reply.byName}`} <span className="text-text-secondary">· {formatDateTime(reply.at)}</span></p>
                        {reply.reason && <ReadMore label={reply.message} text={reply.reason} />}
                    </li>)}</ul></details>}
                {p.loi?.status === 'pending' && <p role="status" className="text-sm">Waiting for offer approval. HR can send the LOI after approval.</p>}
                <div className="flex flex-wrap gap-2">
                    {canEdit && <button type="button" className={action ? BTN_SECONDARY : BTN_PRIMARY} onClick={() => setOpen({ memberId: p.memberId, step: 'calculate' })}>{savedDraft ? 'Edit salary draft' : 'Open CTC calculator'}</button>}
                    {action && !(action === 'request' && needsChanges) && <button type="button" className={BTN_PRIMARY} disabled={!!payIssue && action === 'loi' || action === 'loi' && !savedDraft && !packet?.breakup}
                        onClick={() => setOpen({ memberId: p.memberId, step: action })}>{actionLabel}</button>}
                    {p.stage === 'salary_pending' && savedDraft && <button type="button" className={BTN_PRIMARY} disabled={moving !== null || !!payIssue} onClick={() => void complete(p)}>Mark salary discussion completed</button>}
                </div>
                {open?.memberId === p.memberId && (open.step === action || open.step === 'calculate' && canEdit) && <WorkflowForm key={`${p.memberId}:${open.step}:${packet?.id}`} orgId={orgId} record={record}
                    position={p} fields={data.fields ?? DEFAULT_APPROVAL_FORM} ctcFields={data.ctcFields ?? DEFAULT_CTC_FORM} step={open.step}
                    onClose={() => setOpen(null)} onSaved={(warnings, awaitingApproval) => {
                        if (warnings.length) notify(warnings.join(' '), 'error');
                        else notify(awaitingApproval ? 'Offer is waiting for approval.' : open.step === 'request' ? 'Approval request sent.' : open.step === 'calculate' ? 'Salary draft saved.' : 'LOI and annexure sent.', 'success');
                        setOpen(null); setVersion(n => n + 1); onChanged();
                    }} />}
            </article>;
        })}
        </div>
    </section>;
}

function ApprovalTile({ icon: Icon, label, children }: { icon: LucideIcon; label: string; children: ReactNode }) {
    return <div className="flex min-w-0 items-start gap-3 rounded-2xl border border-border-subtle bg-surface-elevated/75 px-3 py-3.5">
        <span className="grid size-10 shrink-0 place-items-center rounded-full bg-primary/10 text-primary-dark"><Icon className="size-5" aria-hidden /></span>
        <div className="min-w-0 flex-1">
            <dt className="text-xs font-semibold text-text-secondary">{label}</dt>
            <dd className="mt-1 flex flex-col gap-0.5 break-words text-sm font-semibold text-text-primary [&>small]:text-xs [&>small]:font-normal [&>small]:text-text-secondary">{children}</dd>
        </div>
    </div>;
}

function OfferLetterUpload({ orgId, letter, record, role, template, company, canUpload, onUploaded }: {
    orgId: string; letter: NonNullable<ApprovalPosition['offerLetter']>; record: CandidateRecord; role: string; template?: OutreachTemplate; company?: string; canUpload: boolean; onUploaded: () => void;
}) {
    const { notify } = useUi();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [compose, setCompose] = useState(false);
    const [subject, setSubject] = useState('');
    const [message, setMessage] = useState('');
    const [sending, setSending] = useState(false);
    const path = `/api/candidates/offers/${encodeURIComponent(letter.offerId)}${qs({ orgId, document: 'offer-letter' })}`;
    async function upload(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        const form = event.currentTarget;
        setBusy(true); setError('');
        const result = await api(path, { form: new FormData(form) });
        setBusy(false);
        if (result.ok) { form.reset(); onUploaded(); }
        else setError(result.error);
    }
    function openEmail() {
        setError('');
        if (!template) { setError('Refresh the candidate profile to load the offer email template.'); return; }
        const values = { candidate_name: record.fullName, full_name: record.fullName, first_name: record.fullName.split(/\s+/)[0], role, company };
        const subject = fillTemplate(template.subject ?? '', values), body = fillTemplate(template.body, values);
        if (subject.gaps.length || body.gaps.length) { setError('The offer email template needs details that are unavailable for this candidate.'); return; }
        setSubject(subject.text);
        setMessage(body.text);
        setCompose(true);
    }
    async function emailOffer(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (sending || !record.email) return;
        setSending(true); setError('');
        const result = await api(path, { method: 'PATCH', json: { orgId, action: 'email_offer_letter', email: record.email, subject, message } });
        setSending(false);
        if (result.ok) { setCompose(false); notify('Offer letter emailed.', 'success'); }
        else setError(result.error);
        onUploaded();
    }
    return <section aria-label="Offer letter" className="space-y-2 rounded-xl border border-border p-3 text-sm">
        <h5 className="font-semibold">Offer letter</h5>
        {letter.fileName && <a href={path} className="break-all font-medium text-primary underline">Download {letter.fileName}</a>}
        {canUpload && <form onSubmit={upload} className="flex flex-wrap items-end gap-2">
            <label className="min-w-0"><span className={LABEL}>Offer letter PDF (up to 4 MB)</span>
                <input className="block max-w-full text-sm" name="file" type="file" accept="application/pdf,.pdf" required disabled={busy || sending || letter.emailState === 'pending'} />
            </label>
            <button type="submit" className={BTN_SECONDARY} disabled={busy || sending || letter.emailState === 'pending'}>{busy ? 'Uploading…' : letter.fileName ? 'Replace offer letter' : 'Upload offer letter'}</button>
        </form>}
        {letter.emailedAt && <p role="status">Emailed {formatDateTime(letter.emailedAt)}</p>}
        {(letter.emailState === 'pending' || letter.emailState === 'unknown') && <p role="status">Email delivery {letter.emailState === 'pending' ? 'pending' : 'unconfirmed'}. Check the sent mailbox before sending another copy.</p>}
        {canUpload && letter.fileName && !letter.emailState && (record.email ? compose ? (
            <form aria-label="Email offer letter" onSubmit={emailOffer} className="space-y-3">
                <p>To <strong>{record.email}</strong> · Attaching {letter.fileName}</p>
                <label className="block"><span className={LABEL}>Subject</span><input required maxLength={200} value={subject} className={INPUT} onChange={e => setSubject(e.target.value)} disabled={sending} /></label>
                <label className="block"><span className={LABEL}>Message</span><textarea required maxLength={8000} rows={6} value={message} className={INPUT} onChange={e => setMessage(e.target.value)} disabled={sending} /></label>
                <div className="flex gap-2"><button type="button" className={BTN_GHOST} disabled={sending} onClick={() => setCompose(false)}>Cancel</button>
                    <button type="submit" className={BTN_PRIMARY} disabled={sending || busy}>{sending ? 'Sending…' : 'Send email'}</button></div>
            </form>
        ) : <button type="button" className={BTN_PRIMARY} disabled={busy} onClick={openEmail}>Send offer letter</button> : <p>Add the candidate’s email address before sending.</p>)}
        {error && <p role="alert" className="text-error">{error}</p>}
    </section>;
}

type LetterPreview = Awaited<ReturnType<typeof approvalLetter>>;
type HodPreview = { reviewer: { name: string; email: string | null }; pageHtml: string; whatsapp: { text: string } | null;
    email: { subject: string; html: string; editable: { subject: string; body: string } } | null };
function HodName({ position }: { position: ApprovalPosition }) {
    if (!position.defaults.department?.trim() && !position.hod) return <span>Record the hiring department before sending approval.</span>;
    return position.hod ? <strong className="w-fit rounded-md bg-primary/10 px-2 py-1 text-primary">{position.hod}</strong>
        : <span>Assign an active department HOD in HR Configs before sending approval.</span>;
}

function WorkflowForm({ orgId, record, position: p, fields, ctcFields, step, onClose, onSaved }: {
    orgId: string; record: CandidateRecord; position: ApprovalPosition; fields: ApprovalFormField[]; ctcFields: CtcField[]; step: Step;
    onClose: () => void; onSaved: (warnings: string[], awaitingApproval?: boolean) => void;
}) {
    const id = useId();
    const dialog = useRef<HTMLDialogElement>(null);
    const [packet] = useState(p.packet);
    const [details, setDetails] = useState<ApprovalDetails>(() => {
        const saved = packet?.details;
        const proposedCtc = saved?.proposedCtc ?? (p.defaults.proposedCtc || String(record.expectedAnnualCtc ?? ''));
        return {
            ...Object.fromEntries(Object.keys(APPROVAL_FIELDS).map(key => [key, ''])), ...p.defaults,
            candidateName: record.fullName, previousSalary: String(record.currentInhand ?? ''), previousCtc: String(record.currentAnnualCtc ?? ''),
            ...saved, proposedCtc, joiningCtcMonthly: saved?.joiningCtcMonthly ?? monthlyCtc(proposedCtc),
        } as ApprovalDetails;
    });
    const [email, setEmail] = useState(true);
    const [whatsapp, setWhatsapp] = useState(false);
    const [salary, setSalary] = useState(() => salaryDraft(details, packet));
    const [preview, setPreview] = useState<LetterPreview | null>(null);
    const [letter, setLetter] = useState('');
    const [joiningDate, setJoiningDate] = useState('');
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    // Owner 2026-12-09: HR previews (and can edit) the HOD's email, WhatsApp text and approval page before sending.
    const [view, setView] = useState<'form' | 'preview'>('form');
    const [hodPreview, setHodPreview] = useState<HodPreview | null>(null);
    const [emailText, setEmailText] = useState<{ subject: string; body: string } | null>(null);
    const [previewError, setPreviewError] = useState('');
    const [detailsOpen, setDetailsOpen] = useState(false);

    useEffect(() => {
        if (step !== 'request' || view !== 'preview') return;
        const controller = new AbortController();
        const timer = window.setTimeout(() => {
            void api<HodPreview>(PATH, { signal: controller.signal, json: { orgId, memberId: p.memberId, latestId: packet?.id ?? null, action: 'preview',
                details, channels: { email, whatsapp }, ...(email && emailText ? { emailText } : {}) } }).then(res => {
                if (controller.signal.aborted) return;
                if (!res.ok) { setPreviewError(res.error); return; }
                setPreviewError('');
                setHodPreview(res.data);
                if (res.data.email) setEmailText(current => current ?? res.data.email!.editable);
            });
        }, 450);
        return () => { controller.abort(); window.clearTimeout(timer); };
    }, [step, view, orgId, p.memberId, packet?.id, details, email, whatsapp, emailText]);

    useEffect(() => {
        const popup = dialog.current;
        popup?.showModal();
        return () => popup?.close();
    }, []);

    useEffect(() => {
        const controller = new AbortController();
        const signal = controller.signal;
        if (step === 'loi') void api<LetterPreview>(`${PATH}${qs({ orgId, view: 'letter', memberId: p.memberId })}`, { signal })
            .then(res => {
                if (signal.aborted) return;
                if (!res.ok) { setError(res.error); return; }
                setPreview(res.data);
                setLetter(res.data.letter);
                setJoiningDate(res.data.joiningDate);
            });
        return () => controller.abort();
    }, [orgId, p.memberId, step]);

    const calculation = step === 'calculate' ? salaryCalculation(salary) : null;
    const netHike = salaryHike(details.previousSalary, details.proposedSalary);
    const reviewReason = packet?.state === 'changes' || packet?.state === 'rejected' ? packet.reviewReason : null;
    const heading = { request: 'Candidate approval details', calculate: 'Salary Discussion · CTC calculator', loi: 'LOI and salary annexure' }[step];

    async function submit(event: FormEvent) {
        event.preventDefault();
        if (busy || step === 'request' && !p.hod || step === 'calculate' && (!calculation || calculation.issue) || step === 'loi' && !preview) return;
        const channels = { email, whatsapp };
        const draftId = packet?.salaryDraft?.id ?? null;
        const input = step === 'request' ? { details, channels, ...(email && emailText ? { emailText } : {}) }
            : step === 'calculate' ? { draftId, compensation: calculation?.compensation }
            : { draftId: preview!.draftId, letter, joiningDate, channels, allowDirect: true };
        setBusy(true); setError('');
        const res = await api<{ warnings: string[]; awaitingApproval?: boolean }>(PATH, {
            json: { orgId, memberId: p.memberId, latestId: preview?.approvalId ?? packet?.id ?? null, action: step === 'calculate' ? 'draft' : step, ...input },
        });
        setBusy(false);
        if (res.ok) onSaved(res.data.warnings, res.data.awaitingApproval);
        else setError(res.error);
    }

    const detailFields = (
                <div className="grid gap-3 rounded-2xl border border-border-subtle p-4 sm:grid-cols-2 xl:grid-cols-3">
                    {fields.filter(field => field.visible).map(({ key, label, required }) => {
                        const change = (value: string) => setDetails(d => ({
                            ...d, [key]: value, ...(key === 'joiningCtcMonthly' ? { proposedCtc: value ? (Number(value) * 12).toFixed(2) : '' } : {}),
                        }));
                        const options = key === 'hiringType' ? ['Internal', 'External'] : key === 'positionType' ? ['New Position', 'Replacement'] : null;
                        const amount = APPROVAL_MONEY_FIELDS.includes(key) || APPROVAL_PERCENT_FIELDS.includes(key) || key === 'serialNumber';
                        return <label key={key} className="block min-w-0 text-sm"><span className={LABEL}>{label}{key === 'consultantFees' && <span aria-hidden="true"> (%)</span>}</span>
                            {key === 'percentageHike' ? <input className={INPUT} readOnly value={netHike === null ? '' : `${Math.round(netHike)}%`} />
                                : options ? <select className={INPUT} value={details[key] ?? ''} required={required} onChange={e => change(e.target.value)}><option value="">Select</option>{options.map(option => <option key={option}>{option}</option>)}</select>
                                : key === 'reason' ? <textarea aria-label={label} className={INPUT} maxLength={2000} required={required} value={details[key] ?? ''} onChange={e => change(e.target.value)} />
                                : <input className={INPUT} type={amount ? 'number' : key === 'joiningDate' ? 'date' : 'text'} min={amount ? 0 : undefined}
                                    max={key === 'consultantFees' ? 100 : undefined} step={amount ? key === 'serialNumber' ? '1' : '0.01' : undefined}
                                    required={required} value={details[key] ?? ''} onChange={e => change(e.target.value)} />}
                        </label>;
                    })}
                    {(Object.keys(CTC_BONUSES) as (keyof typeof CTC_BONUSES)[]).map(key => <label key={key} className="block min-w-0 text-sm">
                        <span className={LABEL}>{CTC_BONUSES[key]} {key === 'performanceBonus' ? '(₹/year)' : '(₹)'}</span>
                        <input className={INPUT} type="number" min={0} max={1_000_000_000} step="0.01" placeholder="0" value={details[key] ?? ''}
                            onChange={e => setDetails(d => ({ ...d, [key]: e.target.value }))} />
                    </label>)}
                    <p className="text-sm text-text-secondary sm:col-span-2 xl:col-span-3">First-year CTC <strong>{salaryMoney(Number(details.proposedCtc))}</strong> includes {salaryMoney(Number(details.performanceBonus || 0) + Number(details.joiningBonus || 0))} in bonuses.</p>
                </div>
    );
    const noteField = <label className="block text-sm"><span className={LABEL}>Note to HOD · shown at the top of the approval page</span>
        <textarea className={INPUT} rows={3} maxLength={2000} value={details.hodNote ?? ''} onChange={e => setDetails(d => ({ ...d, hodNote: e.target.value }))} /></label>;

    return <dialog ref={dialog} aria-labelledby={id} aria-modal="true"
        className={`m-auto w-[calc(100%-1rem)] overflow-hidden rounded-2xl border border-primary/20 bg-surface text-text-primary shadow-2xl backdrop:bg-slate-950/60 sm:w-[calc(100%-2rem)] ${step === 'calculate'
            ? 'h-[min(calc(96dvh/var(--app-zoom,1)),60rem)] max-w-[90rem]' : 'h-[min(calc(92dvh/var(--app-zoom,1)),56rem)] max-w-[78rem]'}`}
        onKeyDown={e => { if (e.key === 'Escape') e.stopPropagation(); }}
        onCancel={e => { e.preventDefault(); if (!busy) onClose(); }}>
        <form onSubmit={submit} onInvalidCapture={() => setDetailsOpen(true)} aria-labelledby={id} className="flex h-full min-h-0 flex-col">
            <header className="flex items-start justify-between gap-3 border-b border-border-subtle bg-primary/5 px-4 py-3 sm:px-6">
                <div><h3 id={id} className="font-display text-lg font-semibold">{heading}</h3><p className="text-sm text-text-secondary">{record.fullName} · {p.title}</p></div>
                <button type="button" className={BTN_GHOST} aria-label="Close" onClick={onClose} disabled={busy}><X aria-hidden className="size-5" /></button>
            </header>
            <fieldset disabled={busy} className={`min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3 sm:px-6 ${step === 'calculate' ? 'bg-slate-50/75 dark:bg-slate-950/20' : ''}`}>
                {step === 'request' && view === 'preview' && <div className="grid gap-4 xl:grid-cols-2">
                    <section aria-label="Message to the HOD" className="min-w-0 space-y-3">
                        <h4 className="text-base font-semibold">Email to {hodPreview?.reviewer.name ?? p.hod}{hodPreview?.reviewer.email && <span className="font-normal text-text-secondary"> · {hodPreview.reviewer.email}</span>}</h4>
                        {!email ? <p className="text-sm text-text-secondary">Email is not selected below.</p> : emailText ? <>
                            <label className="block text-sm"><span className={LABEL}>Subject</span>
                                <input className={INPUT} required maxLength={250} value={emailText.subject} onChange={e => setEmailText({ ...emailText, subject: e.target.value })} /></label>
                            <label className="block text-sm"><span className={LABEL}>Message</span>
                                <textarea className={INPUT} required rows={8} maxLength={8000} value={emailText.body} onChange={e => setEmailText({ ...emailText, body: e.target.value })} /></label>
                            <p className="text-xs text-text-secondary"><code>{'{{event_details}}'}</code> shows the department, location and joining date. <code>{'{{approval_link}}'}</code> is the HOD’s link, created when you send. These edits apply to this send only.</p>
                            <button type="button" className={BTN_GHOST} onClick={() => setEmailText(null)}>Reset to the standard text</button>
                            {hodPreview?.email && <iframe title="Email preview" sandbox="" srcDoc={hodPreview.email.html} className="h-80 w-full rounded-xl border border-border-subtle bg-white" />}
                        </> : <p role="status" className="text-sm">Loading the email…</p>}
                        {whatsapp && <div className="space-y-1">
                            <h4 className="text-base font-semibold">WhatsApp to the HOD</h4>
                            <p className="text-xs text-text-secondary">WhatsApp sends the approved template, so its wording cannot be edited here; edit the details to change what is filled in.</p>
                            <p className="whitespace-pre-wrap break-words rounded-xl border border-border-subtle bg-surface-elevated p-3 text-sm">{hodPreview?.whatsapp?.text ?? 'Loading…'}</p>
                        </div>}
                    </section>
                    <section aria-label="HOD approval page" className="min-w-0 space-y-3">
                        <h4 className="text-base font-semibold">Approval page the HOD opens</h4>
                        {noteField}
                        {hodPreview ? <iframe title="HOD approval page preview" sandbox="" srcDoc={hodPreview.pageHtml} className="h-[34rem] w-full rounded-xl border border-border-subtle bg-white" />
                            : !previewError && <p role="status" className="text-sm">Loading the preview…</p>}
                        <details open={detailsOpen} onToggle={e => setDetailsOpen(e.currentTarget.open)} className="rounded-xl border border-border-subtle p-3">
                            <summary className="cursor-pointer text-sm font-semibold">Edit page details</summary>
                            <div className="mt-3">{detailFields}</div>
                        </details>
                    </section>
                    {previewError && <p role="alert" className="text-sm text-error xl:col-span-2">{previewError}</p>}
                </div>}
                {step === 'request' && view === 'form' && <>
                    {reviewReason && <div className="rounded-xl border border-border-subtle bg-surface-elevated p-3 text-sm">
                        <p className="font-semibold">Reviewer’s notes</p>
                        <p className="mt-1 whitespace-pre-wrap break-words text-text-secondary">{reviewReason}</p>
                    </div>}
                    {detailFields}
                    {noteField}
                    <div className="space-y-1 text-sm" role="group" aria-label="Approval recipient">
                        <p className={LABEL}>Department HOD</p>
                        <HodName position={p} />
                    </div>
                </>}
                {step === 'calculate' && <SalaryCalculator draft={salary} onChange={setSalary} approved={details} checkApproved={packet?.state === 'approved'} fields={ctcFields} />}
                {step === 'loi' && (preview ? <>
                    <label className="block text-sm"><span className={LABEL}>Joining date</span><input type="date" className={INPUT} required value={joiningDate} onChange={e => setJoiningDate(e.target.value)} /></label>
                    <label className="block text-sm"><span className={LABEL}>Edit letter of intent</span><textarea rows={8} required minLength={20} maxLength={20000} className={INPUT} value={letter} onChange={e => setLetter(e.target.value)} /></label>
                    <section aria-label="LOI and annexure preview" className={`${CARD} space-y-4 p-4 text-sm`}>
                        <h4 className="text-base font-semibold">Preview for the candidate</h4>
                        <p className="whitespace-pre-wrap break-words">{letter.replace(/\{\{\s*joining_date\s*\}\}/g, joiningDate || '[Joining date]')}</p>
                        <h5 className="font-semibold">Salary annexure</h5>
                        <div className="grid gap-3 lg:grid-cols-3">
                            {([['Monthly earnings', preview.annexure.earnings], ['Monthly deductions', preview.annexure.deductions],
                                ['Annual employer contributions', preview.annexure.benefits], ['Annual bonuses', preview.annexure.bonuses]] as const)
                                .filter(([label, rows]) => label !== 'Annual bonuses' || rows.length > 0).map(([label, rows]) => <div key={label}>
                                <h6 className="font-medium">{label}</h6><dl>{rows.map(([name, value]) => <div key={name} className="flex justify-between gap-3 border-b border-border-subtle py-1">
                                    <dt>{name}</dt><dd className="shrink-0">{salaryMoney(value)}</dd>
                                </div>)}</dl>
                            </div>)}
                        </div>
                        <dl className="grid gap-2 rounded-lg bg-surface-elevated p-3 sm:grid-cols-3">
                            <div><dt>Monthly gross</dt><dd className="font-semibold">{salaryMoney(preview.annexure.gross)}</dd></div>
                            <div><dt>{preview.annexure.netLabel}</dt><dd className="font-semibold">{salaryMoney(preview.annexure.net)}</dd></div>
                            <div><dt>Annual CTC</dt><dd className="font-semibold">{salaryMoney(preview.annexure.annualCtc)}</dd></div>
                        </dl>
                    </section>
                </> : !error && <p role="status">Loading the LOI and salary annexure…</p>)}
                {step === 'loi' && <p className="text-sm">An LOI within the approved budget goes directly to the candidate. An offer above budget goes to the HR Head and Director. If no budget maximum is set, the HR Head reviews it.</p>}
                {step !== 'calculate' && <div className="flex flex-wrap gap-4 text-sm" role="group" aria-label="Delivery channels">
                    <label><input type="checkbox" checked={email} onChange={e => setEmail(e.target.checked)} /> Email</label>
                    <label><input type="checkbox" checked={whatsapp} onChange={e => setWhatsapp(e.target.checked)} /> WhatsApp</label>
                </div>}
                {error && <p role="alert" className="text-sm text-error">{error}</p>}
            </fieldset>
            <div className="flex shrink-0 flex-wrap justify-end gap-2 border-t border-border-subtle bg-surface px-4 py-3 sm:px-6">
                <button type="button" className={BTN_GHOST} disabled={busy} onClick={onClose}>Cancel</button>
                {step === 'request' && <button type="button" className={BTN_SECONDARY} disabled={busy || !p.hod || view === 'form' && !email && !whatsapp}
                    onClick={() => setView(v => v === 'form' ? 'preview' : 'form')}>{view === 'form' ? 'Preview' : 'Back to form'}</button>}
                <button type="submit" className={BTN_PRIMARY} disabled={busy || step === 'calculate' && (!calculation || !!calculation.issue)
                    || (step === 'loi' || step === 'request') && !email && !whatsapp || step === 'loi' && !preview
                    || step === 'request' && !p.hod}>
                    {busy ? 'Saving…' : step === 'request' ? 'Send approval request'
                        : step === 'calculate' ? 'Save salary draft' : p.loi?.status === 'approved' ? 'Send LOI and annexure' : 'Send LOI or request approval'}
                </button>
            </div>
        </form>
    </dialog>;
}
