'use client';

import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { CalendarClock, ClipboardList, FileCheck2, Handshake, History, MessageSquareText, ShieldCheck, X, type LucideIcon } from 'lucide-react';
import { APPROVAL_FIELDS, APPROVAL_MONEY_FIELDS, APPROVAL_PERCENT_FIELDS, APPROVAL_TARGETS, DEFAULT_APPROVAL_FORM, approvalCompensationFields, monthlyCtc, salaryHike, type ApprovalDetails, type ApprovalFormField, type ApprovalPosition, type ApprovalTarget } from '@/backend/lib/candidates/candidate-approval-types';
import { calculateCompensation, ctcSnapshot, ctcStateFor, CTC_WAGES, type CtcScenario } from '@/backend/lib/candidates/ctc-calculator';
import { OFFER_STATUS_LABELS, type CandidateRecord } from '@/backend/lib/candidates/types';
import { api, qs } from './api';
import { formatDateTime, formatInr } from './format';
import { ReadMore } from './CandidateOverview';
import { SalaryCalculator, SalaryTotals, draftLines, draftRates, salaryDraft } from './SalaryCalculator';
import { BTN_GHOST, BTN_PRIMARY, BTN_SECONDARY, CARD, CopyButton, INPUT, LABEL, Tag, useUi } from './ui';

type Workflow = { positions: ApprovalPosition[]; fields?: ApprovalFormField[] };
type Step = 'request' | 'share' | 'loi';
const PATH = '/api/candidates/approval-workflow';
const REVIEW = { pending: 'Awaiting approval', approved: 'Approved', rejected: 'Rejected', changes: 'Changes requested' };
const meetingTime = (iso: string) => new Date(iso).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' });

export default function CandidateApproval({ orgId, record, nonce, activePosition, activeStage, onChanged }: {
    orgId: string; record: CandidateRecord; nonce: number; activePosition?: string; activeStage?: string; onChanged: () => void;
}) {
    const { notify } = useUi();
    const [data, setData] = useState<Workflow | null>(null);
    const [readAt, setReadAt] = useState(Date.now);
    const [error, setError] = useState('');
    const [version, setVersion] = useState(0);
    const [chosenPosition, setChosenPosition] = useState('');
    const [open, setOpen] = useState<{ memberId: string; step: Step } | null>(null);
    const [sharedLink, setSharedLink] = useState<{ memberId: string; url: string } | null>(null);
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
                setReadAt(Date.now());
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
        <div className="overflow-hidden rounded-[24px] border border-indigo-200/60 bg-surface shadow-[var(--w-shadow)] dark:border-indigo-400/20">
            <header className="flex flex-wrap items-center gap-3 border-b border-indigo-200/50 bg-gradient-to-br from-indigo-50 via-surface to-violet-100/70 px-4 py-5 dark:border-indigo-400/20 dark:from-indigo-500/[.12] dark:to-violet-500/[.13] @lg:px-6">
                <span className="grid size-12 shrink-0 place-items-center rounded-2xl bg-indigo-100 text-indigo-700 dark:bg-indigo-400/20 dark:text-indigo-200"><Handshake className="size-6" aria-hidden /></span>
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
            const upcomingMeetingAt = packet?.meetingAt && Date.parse(packet.meetingAt) > readAt ? packet.meetingAt : null;
            const action = p.stage === 'pending_approval' ? 'request' : p.stage === 'approval_granted' && packet?.state === 'approved' ? 'share'
                : p.stage === 'salary_completed' && packet?.salaryResponse === 'agreed' && (!p.loi || ['approved', 'pending', 'rejected', 'withdrawn'].includes(p.loi.status)) ? 'loi' : null;
            const actionLabel = action === 'request' ? packet?.state === 'changes' || packet?.state === 'rejected' ? 'Revise and resend approval' : packet?.state === 'pending' ? 'Resend approval request' : 'Request approval'
                : action === 'share' ? upcomingMeetingAt ? 'Share salary annexure' : 'Schedule salary discussion' : 'Send LOI';
            return <article key={p.memberId} className="space-y-4 p-4 @lg:p-6">
                <dl className="grid gap-3 @lg:grid-cols-2">
                    <ApprovalTile icon={ClipboardList} color="bg-indigo-100 text-indigo-700 dark:bg-indigo-400/20 dark:text-indigo-200" label="Requisition raised by">
                        <span>{p.raiser ?? 'No requisition requester recorded'}</span>
                    </ApprovalTile>
                    <ApprovalTile icon={ShieldCheck} color="bg-emerald-100 text-emerald-700 dark:bg-emerald-400/20 dark:text-emerald-200" label="Candidate approval">
                        <span>{packet ? REVIEW[packet.state] : 'Awaiting request'}</span>
                        {packet?.reviewer && <small>{packet.reviewer}{packet.reviewedAt && ` · ${formatDateTime(packet.reviewedAt)}`}</small>}
                        {packet?.reviewReason && <ReadMore label="the reviewer’s response" text={packet.reviewReason} />}
                    </ApprovalTile>
                    <ApprovalTile icon={MessageSquareText} color="bg-orange-100 text-orange-700 dark:bg-orange-400/20 dark:text-orange-200" label="Candidate’s salary response">
                        <span>{packet?.salaryResponse === 'agreed' ? 'Agreed' : packet?.salaryResponse === 'changes' ? 'Requested changes'
                            : packet?.meetingUrl ? 'Awaiting response' : 'Awaiting salary discussion'}</span>
                        {packet?.salaryRespondedAt && <small>{formatDateTime(packet.salaryRespondedAt)}</small>}
                        {packet?.salaryReason && <ReadMore label="the candidate’s salary response" text={packet.salaryReason} />}
                    </ApprovalTile>
                    <ApprovalTile icon={FileCheck2} color="bg-violet-100 text-violet-700 dark:bg-violet-400/20 dark:text-violet-200" label="LOI status">
                        <span>{p.loi?.status === 'approved' ? 'Ready to send' : p.loi?.status === 'accepted' ? 'Accepted' : p.loi ? OFFER_STATUS_LABELS[p.loi.status] : 'Awaiting LOI'}</span>
                        {p.loi?.reason && <ReadMore label="the LOI response" text={p.loi.reason} />}
                    </ApprovalTile>
                </dl>
                {packet?.meetingUrl && <p className="flex flex-wrap items-center gap-2 rounded-xl border border-border-subtle bg-surface-elevated p-3 text-sm">
                    <CalendarClock className="size-4 text-primary" aria-hidden />
                    {packet.meetingAt && <span>{meetingTime(packet.meetingAt)} IST</span>}
                    <a href={packet.meetingUrl} className="text-primary underline" target="_blank" rel="noreferrer">Join salary discussion</a>
                </p>}
                {packet?.breakup && ctcSnapshot(packet.breakup) && <SalaryTotals lines={packet.breakup} />}
                {p.offerLetter && (p.stage === 'offer' || p.offerLetter.fileName) && <OfferLetterUpload orgId={orgId} letter={p.offerLetter} record={record} role={p.title}
                    canUpload={p.stage === 'offer' && p.loi?.status === 'accepted'} onUploaded={() => setVersion(n => n + 1)} />}
                {!!p.responses?.length && <details className="rounded-xl border border-border-subtle px-3 py-2.5 text-sm"><summary className="cursor-pointer font-semibold"><History className="mr-2 inline size-4 align-text-bottom text-primary" aria-hidden />Response history</summary>
                    <ul className="ml-2 mt-3 space-y-3 border-l border-indigo-200 pl-3 dark:border-indigo-400/30">{p.responses.map(reply => <li key={reply.id}>
                        <p>{reply.message}{reply.byName && ` · ${reply.byName}`} <span className="text-text-secondary">· {formatDateTime(reply.at)}</span></p>
                        {reply.reason && <ReadMore label={reply.message} text={reply.reason} />}
                    </li>)}</ul></details>}
                {!!p.testReviews?.length && <details className="rounded-xl border border-border-subtle px-3 py-2.5 text-sm"><summary className="cursor-pointer font-semibold">Test reviews</summary>
                    <ul className="mt-2 space-y-1">{p.testReviews.map(review => <li key={review.id}>
                        {review.reviewer_name} · {REVIEW[review.state]}{review.review_reason && <ReadMore label={`Test response from ${review.reviewer_name}`} text={review.review_reason} />}
                    </li>)}</ul>
                </details>}
                {sharedLink?.memberId === p.memberId && p.stage === 'approval_granted' && <p className="flex flex-wrap items-center gap-2 break-all text-sm"><a href={sharedLink.url} className="text-primary underline" target="_blank" rel="noreferrer">Open the salary discussion link</a><CopyButton value={sharedLink.url} label="Copy salary discussion link" /></p>}
                {action && open?.memberId !== p.memberId && <button type="button" className={BTN_PRIMARY} onClick={() => setOpen({ memberId: p.memberId, step: action })}>{actionLabel}</button>}
                {p.stage === 'salary_pending' && packet?.salaryResponse === 'agreed' && <button type="button" className={BTN_PRIMARY} disabled={moving !== null} onClick={() => void complete(p)}>Mark salary discussion completed</button>}
                {open?.memberId === p.memberId && open.step === action && <WorkflowForm key={`${p.memberId}:${action}:${packet?.id}`} orgId={orgId} record={record}
                    position={p} fields={data.fields ?? DEFAULT_APPROVAL_FORM} step={open.step} upcomingMeetingAt={upcomingMeetingAt} onClose={() => setOpen(null)} onSaved={(url, warnings, test) => {
                        if (url) setSharedLink({ memberId: p.memberId, url });
                        if (warnings.length) notify(warnings.join(' '), 'error');
                        else notify(test ? 'Team test links sent.' : open.step === 'request' ? 'Approval request sent.' : open.step === 'share' ? 'Salary discussion scheduled. The annexure link is ready.' : 'LOI sent.', 'success');
                        setOpen(null); setVersion(n => n + 1); if (!test) onChanged();
                    }} />}
            </article>;
        })}
        </div>
    </section>;
}

function ApprovalTile({ icon: Icon, color, label, children }: { icon: LucideIcon; color: string; label: string; children: ReactNode }) {
    return <div className="flex min-w-0 items-start gap-3 rounded-2xl border border-border-subtle bg-surface-elevated/75 px-3 py-3.5">
        <span className={`grid size-10 shrink-0 place-items-center rounded-full ${color}`}><Icon className="size-5" aria-hidden /></span>
        <div className="min-w-0 flex-1">
            <dt className="text-xs font-semibold text-text-secondary">{label}</dt>
            <dd className="mt-1 flex flex-col gap-0.5 break-words text-sm font-semibold text-text-primary [&>small]:text-xs [&>small]:font-normal [&>small]:text-text-secondary">{children}</dd>
        </div>
    </div>;
}

function OfferLetterUpload({ orgId, letter, record, role, canUpload, onUploaded }: {
    orgId: string; letter: NonNullable<ApprovalPosition['offerLetter']>; record: CandidateRecord; role: string; canUpload: boolean; onUploaded: () => void;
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
        setSubject(`Offer letter for ${role}`);
        setMessage(`Hi ${record.fullName.split(/\s+/)[0]},\n\nPlease find your offer letter for the ${role} position attached. Please let us know if you have any questions.\n\nRegards,\nHR team`);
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

function WorkflowForm({ orgId, record, position: p, fields, step, upcomingMeetingAt, onClose, onSaved }: {
    orgId: string; record: CandidateRecord; position: ApprovalPosition; fields: ApprovalFormField[]; step: Step;
    upcomingMeetingAt: string | null;
    onClose: () => void; onSaved: (url: string | undefined, warnings: string[], test: boolean) => void;
}) {
    const id = useId();
    const dialog = useRef<HTMLDialogElement>(null);
    const [details, setDetails] = useState<ApprovalDetails>(() => {
        const proposedCtc = p.packet?.details.proposedCtc ?? (p.defaults.proposedCtc || String(record.expectedAnnualCtc ?? ''));
        return {
            ...Object.fromEntries(Object.keys(APPROVAL_FIELDS).map(key => [key, ''])), ...p.defaults,
            candidateName: record.fullName, previousSalary: String(record.currentInhand ?? ''), previousCtc: String(record.currentAnnualCtc ?? ''),
            ...p.packet?.details, proposedCtc, joiningCtcMonthly: p.packet?.details.joiningCtcMonthly ?? monthlyCtc(proposedCtc),
        } as ApprovalDetails;
    });
    const [target, setTarget] = useState<ApprovalTarget>('raiser');
    type Teams = Record<'hr' | 'tech', { id: string; name: string }[]>;
    const [teams, setTeams] = useState<Teams | null>(null);
    const [email, setEmail] = useState(true);
    const [whatsapp, setWhatsapp] = useState(false);
    const [meetingAt, setMeetingAt] = useState('');
    const [salary, setSalary] = useState(() => salaryDraft(details.location, p.packet?.breakup, p.packet?.compensation, details.joiningDate));
    const [scenario, setScenario] = useState<CtcScenario>(() => p.packet?.compensation?.scenario ?? {
        mode: 'annualCtc', target: Number(details.proposedCtc) || NaN, previousAnnual: Number(details.previousCtc) || undefined,
    });
    const [letter, setLetter] = useState<string | null>(null);
    const [joiningDate, setJoiningDate] = useState(p.packet?.details.joiningDate ?? '');
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);

    useEffect(() => {
        const popup = dialog.current;
        popup?.showModal();
        return () => popup?.close();
    }, []);

    useEffect(() => {
        if (step !== 'loi' && target === 'raiser') return;
        const controller = new AbortController();
        if (step === 'loi') void api<{ letter: string; joiningDate: string }>(`${PATH}${qs({ orgId, view: 'letter', memberId: p.memberId })}`, { signal: controller.signal })
            .then(res => { if (!controller.signal.aborted) { if (res.ok) { setLetter(res.data.letter); setJoiningDate(res.data.joiningDate); } else setError(res.error); } });
        else void api<Teams>(`${PATH}${qs({ orgId, view: 'teams' })}`, { signal: controller.signal })
            .then(res => { if (!controller.signal.aborted) { if (res.ok) setTeams(res.data); else setError(res.error); } });
        return () => controller.abort();
    }, [orgId, p.memberId, step, target]);

    const hike = salaryHike(details.previousCtc, details.proposedCtc);
    const annual = Number(details.proposedCtc);
    const rates = step === 'request' ? draftRates(salary) : null;
    const calculation = rates ? calculateCompensation(scenario, rates.inputs) : null;
    const autoFill = calculation && !calculation.issue ? approvalCompensationFields(calculation.lines) : null;
    const formDetails = { ...details, ...autoFill };
    const netHike = salaryHike(formDetails.previousSalary, formDetails.proposedSalary);
    const teamTest = step === 'request' && target !== 'raiser';
    function changeLocation(location: string) {
        setDetails(d => ({ ...d, location }));
        setSalary(s => {
            const state = ctcStateFor(location);
            if (state === s.state) return s;
            const wage = state && s.skill ? CTC_WAGES[state][s.skill] : undefined;
            return { ...s, state, basicFloor: String(wage?.[0] ?? ''), vda: String(wage?.[1] ?? ''), lines: null, reviewed: false };
        });
    }
    const submit = async (event: FormEvent) => {
        event.preventDefault();
        const breakup = step === 'share' ? draftLines(salary, annual) : null;
        if (step === 'share' && (!breakup || !salary.reviewed)) return;
        setBusy(true); setError('');
        const channels = { email, whatsapp };
        const input = step === 'request' ? { details: formDetails, target, channels, ...(rates && autoFill ? { compensation: { ...rates, scenario } } : {}) }
            : step === 'share' ? { ...(upcomingMeetingAt ? {} : { meetingAt }), breakup, email, payrollReview: {
                state: salary.state, skill: salary.skill, basicFloor: Number(salary.basicFloor), vdaFloor: Number(salary.vda), confirmed: salary.reviewed,
            } } : { letter, joiningDate, channels };
        const res = await api<{ url?: string; warnings: string[] }>(PATH, { json: { orgId, memberId: p.memberId, latestId: p.packet?.id ?? null, action: step, ...input } });
        setBusy(false);
        if (res.ok) onSaved(res.data.url, res.data.warnings, teamTest);
        else setError(res.error);
    };
    const heading = step === 'request' ? 'Candidate approval details' : step === 'share' ? 'Salary discussion and CTC calculator' : 'Edit and send letter of intent';
    const popup = step !== 'loi';
    const form = <form onSubmit={submit} aria-labelledby={id} className={popup ? 'flex h-full min-h-0 flex-col' : `${CARD} space-y-4 p-3`}>
        <header className={popup ? 'flex items-start justify-between gap-3 border-b border-border-subtle bg-indigo-50/70 px-4 py-3 sm:px-6 dark:bg-indigo-400/10' : ''}>
            <div><h3 id={id} className="font-display text-lg font-semibold">{heading}</h3>{popup && <p className="text-sm text-text-secondary">{record.fullName} · {p.title}</p>}</div>
            {popup && <button type="button" className={BTN_GHOST} aria-label="Close" onClick={onClose} disabled={busy}><X aria-hidden className="size-5" /></button>}
        </header>
        <fieldset disabled={busy} className={popup ? 'min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3 sm:px-6' : 'space-y-3'}>
            {step === 'request' && <>
                <SalaryCalculator draft={salary} onChange={setSalary} annual={annual} location={details.location} scenario={scenario}
                    onScenarioChange={setScenario} onLocationChange={fields.some(field => field.visible && field.key === 'location') ? changeLocation : undefined} />
                <div className="grid gap-3 rounded-2xl border border-border-subtle p-4 sm:grid-cols-2 xl:grid-cols-3">
                    {fields.filter(field => field.visible).map(({ key, label, required }) => {
                        const change = (value: string) => {
                            if (key === 'location') { changeLocation(value); return; }
                            if (key === 'joiningCtcMonthly' && scenario.mode === 'annualCtc') setScenario(s => ({ ...s, target: value ? Number(value) * 12 : NaN }));
                            setDetails(d => ({ ...d, [key]: value, ...(key === 'joiningCtcMonthly' ? { proposedCtc: value ? (Number(value) * 12).toFixed(2) : '' } : {}) }));
                        };
                        const options = key === 'hiringType' ? ['Internal', 'External'] : key === 'positionType' ? ['New Position', 'Replacement'] : null;
                        const amount = APPROVAL_MONEY_FIELDS.includes(key) || APPROVAL_PERCENT_FIELDS.includes(key) || key === 'serialNumber';
                        return <label key={key} className="block min-w-0 text-sm"><span className={LABEL}>{label}{key === 'consultantFees' && <span aria-hidden="true"> (%)</span>}</span>
                            {key === 'percentageHike' ? <input className={INPUT} readOnly value={netHike === null ? '' : `${Math.round(netHike)}%`} />
                                : options ? <select className={INPUT} value={details[key] ?? ''} required={required} onChange={e => change(e.target.value)}><option value="">Select</option>{options.map(option => <option key={option}>{option}</option>)}</select>
                                : key === 'reason' ? <textarea className={INPUT} maxLength={2000} required={required} value={details[key] ?? ''} onChange={e => change(e.target.value)} />
                                : <input className={INPUT} type={amount ? 'number' : key === 'joiningDate' ? 'date' : 'text'} min={amount ? 0 : undefined}
                                    max={key === 'consultantFees' ? 100 : undefined} step={amount ? key === 'serialNumber' ? '1' : '0.01' : undefined}
                                    readOnly={!!autoFill && key in autoFill} required={required} value={formDetails[key] ?? ''} onChange={e => change(e.target.value)} />}
                        </label>;
                    })}
                </div>
                <label className="block text-sm"><span className={LABEL}>Send approval to</span><select className={INPUT} value={target} onChange={e => setTarget(e.target.value as ApprovalTarget)}>
                    {Object.entries(APPROVAL_TARGETS).map(([key, name]) => <option key={key} value={key}>{key === 'raiser' ? `${name} · ${p.raiser ?? 'No requester recorded'}` : name}</option>)}</select></label>
                {target !== 'raiser' && <p role="status" className="text-sm text-text-secondary">
                    {!teams ? 'Loading team…' : teams[target].length ? `${teams[target].length} active team members. Each gets a personal test link.` : 'No active team members.'}
                </p>}
            </>}
            {step === 'share' && <>
                {upcomingMeetingAt ? <p className="text-sm">Meeting scheduled for <strong>{meetingTime(upcomingMeetingAt)} IST</strong></p>
                    : <label className="block text-sm"><span className={LABEL}>Meeting date and time (IST)</span>
                        <input className={INPUT} required type="datetime-local" value={meetingAt} onChange={e => setMeetingAt(e.target.value)} />
                    </label>}
                <p className="text-sm">{details.previousCtc && <>Previous annual CTC <strong>{formatInr(Number(details.previousCtc))}</strong> · </>}
                    Approved annual CTC <strong>{formatInr(Number(details.proposedCtc))}</strong>{hike !== null && ` · ${hike.toFixed(1)}% hike`}</p>
                <SalaryCalculator draft={salary} onChange={setSalary} annual={annual} location={details.location} />
            </>}
            {step === 'loi' && (letter === null ? !error && <p role="status">Loading LOI template…</p> : <>
                <label className="block text-sm"><span className={LABEL}>Joining date</span><input type="date" className={INPUT} required value={joiningDate} onChange={e => setJoiningDate(e.target.value)} /></label>
                <label className="block text-sm"><span className={LABEL}>Letter of intent</span><textarea rows={12} required minLength={20} maxLength={20000} className={INPUT} value={letter} onChange={e => setLetter(e.target.value)} /></label>
            </>)}
            <div className="flex flex-wrap gap-4 text-sm" role="group" aria-label="Delivery channels">
                <label><input type="checkbox" checked={email} onChange={e => setEmail(e.target.checked)} /> Email{step === 'share' && ' the calendar invite and salary annexure to the candidate'}</label>
                {step !== 'share' && <label><input type="checkbox" checked={whatsapp} onChange={e => setWhatsapp(e.target.checked)} /> WhatsApp</label>}
            </div>
            {error && <p role="alert" className="text-sm text-error">{error}</p>}
        </fieldset>
        <div className={popup ? 'flex shrink-0 flex-wrap justify-end gap-2 border-t border-border-subtle bg-surface px-4 py-3 sm:px-6' : 'flex flex-wrap justify-end gap-2'}><button type="button" className={BTN_GHOST} disabled={busy} onClick={onClose}>Cancel</button>
            <button type="submit" className={BTN_PRIMARY} disabled={busy || step === 'share' && !salary.reviewed || step !== 'share' && !email && !whatsapp || step === 'loi' && letter === null
                || step === 'request' && (!!rates && !autoFill || (target === 'raiser' ? !p.raiser : !teams?.[target].length))}>
                {busy ? 'Saving…' : step === 'request' ? teamTest ? 'Send team test' : 'Send approval request' : step === 'share' ? upcomingMeetingAt ? 'Share salary annexure' : 'Schedule meeting' : 'Send LOI'}
            </button></div>
    </form>;
    return popup ? <dialog ref={dialog} aria-labelledby={id} aria-modal="true"
        className="m-auto h-[min(calc(92dvh/var(--app-zoom,1)),56rem)] w-[calc(100%-1rem)] max-w-[78rem] overflow-hidden rounded-2xl border border-indigo-200/60 bg-surface text-text-primary shadow-2xl backdrop:bg-slate-950/60 sm:w-[calc(100%-2rem)] dark:border-indigo-400/20"
        onKeyDown={e => { if (e.key === 'Escape') e.stopPropagation(); }}
        onCancel={e => { e.preventDefault(); if (!busy) onClose(); }}>{form}</dialog> : form;
}
