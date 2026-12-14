'use client';

import FinalLetterEditor from './FinalLetterEditor';

import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { AlertTriangle, CalendarClock, ClipboardList, FileCheck2, Handshake, History, MessageSquareText, ShieldCheck, X, type LucideIcon } from 'lucide-react';
import { APPROVAL_FIELDS, APPROVAL_MONEY_FIELDS, APPROVAL_PERCENT_FIELDS, DEFAULT_APPROVAL_FORM, monthlyCtc, salaryHike, type ApprovalDetails, type ApprovalFormField, type ApprovalPosition } from '@/backend/lib/candidates/candidate-approval-types';
import { CTC_BONUSES, ctcSnapshot, DEFAULT_CTC_FORM, type CtcField } from '@/backend/lib/candidates/ctc-calculator';
import { MessagePreviewEditor } from './MessagePreviewEditor';
import type { MessageEdits } from '@/backend/lib/candidates/message-edits';
import type { OutreachSettings } from '@/backend/lib/candidates/outreach-settings';
import type { approvalLetter } from '@/backend/lib/candidates/candidate-approval';
import { OFFER_STATUS_LABELS, type CandidateRecord } from '@/backend/lib/candidates/types';
import { api, qs } from './api';
import { formatDateTime } from './format';
import { ReadMore } from './CandidateOverview';
import { SalaryCalculator, SalaryTotals, salaryCalculation, salaryDraft, salaryMoney } from './SalaryCalculator';
import { BTN_GHOST, BTN_PRIMARY, BTN_SECONDARY, CARD, CopyButton, INPUT, LABEL, Tag, useUi } from './ui';

type Workflow = { positions: ApprovalPosition[]; fields?: ApprovalFormField[]; ctcFields?: CtcField[] };
type Step = 'request' | 'calculate' | 'share' | 'loi';
type TestReview = NonNullable<ApprovalPosition['testReviews']>[number];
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
    const [open, setOpen] = useState<{ memberId: string; step: Step; testReview?: TestReview } | null>(null);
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
            const savedDraft = packet?.salaryDraft;
            const canEdit = packet?.state === 'approved' && ['approval_granted', 'salary_pending', 'salary_completed'].includes(p.stage)
                && (!p.loi || !['released', 'accepted', 'joined'].includes(p.loi.status));
            const upcomingMeetingAt = packet?.meetingAt && Date.parse(packet.meetingAt) > readAt ? packet.meetingAt : null;
            const action = p.stage === 'pending_approval' ? 'request' : p.stage === 'approval_granted' && packet?.state === 'approved' ? 'share'
                : p.stage === 'salary_completed' && packet?.salaryResponse === 'agreed' && (!p.loi || ['approved', 'pending', 'rejected', 'withdrawn'].includes(p.loi.status)) ? 'loi' : null;
            const actionLabel = action === 'request' ? packet?.state === 'changes' || packet?.state === 'rejected' ? 'Revise and resend approval' : packet?.state === 'pending' ? 'Resend approval request' : 'Request approval'
                : action === 'share' ? upcomingMeetingAt ? 'Share salary annexure' : 'Schedule salary discussion' : 'Preview LOI and annexure';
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
                    <ApprovalTile icon={ClipboardList} color="bg-indigo-100 text-indigo-700 dark:bg-indigo-400/20 dark:text-indigo-200" label="Requisition raised by">
                        <span>{p.raiser ?? 'No requisition requester recorded'}</span>
                    </ApprovalTile>
                    <ApprovalTile icon={ShieldCheck} color="bg-emerald-100 text-emerald-700 dark:bg-emerald-400/20 dark:text-emerald-200" label="Candidate approval">
                        <span>{packet ? REVIEW[packet.state] : 'Awaiting request'}</span>
                        {packet?.reviewer && <small>{packet.reviewer}{packet.reviewedAt && ` · ${formatDateTime(packet.reviewedAt)}`}</small>}
                        {!needsChanges && packet?.reviewReason && <ReadMore label="the reviewer’s response" text={packet.reviewReason} />}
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
                {savedDraft ? <div className="space-y-2">
                    <p className="text-sm font-medium">Salary draft saved · {formatDateTime(savedDraft.savedAt)}</p><SalaryTotals lines={savedDraft.lines} />
                </div> : packet?.breakup && ctcSnapshot(packet.breakup) && <SalaryTotals lines={packet.breakup} />}
                {p.offerLetter && (p.stage === 'offer' || p.offerLetter.fileName || p.offerLetter.generatedRevision) && <OfferLetterUpload key={JSON.stringify([p.offerLetter.offerId,p.offerLetter.generatedRevision,p.offerLetter.uploadedRevision])} orgId={orgId} letter={p.offerLetter} record={record} role={p.title}
                    canUpload={p.stage === 'offer' && p.loi?.status === 'accepted'} onUploaded={() => setVersion(n => n + 1)} />}
                {!!p.responses?.length && <details className="rounded-xl border border-border-subtle px-3 py-2.5 text-sm"><summary className="cursor-pointer font-semibold"><History className="mr-2 inline size-4 align-text-bottom text-primary" aria-hidden />Response history</summary>
                    <ul className="ml-2 mt-3 space-y-3 border-l border-indigo-200 pl-3 dark:border-indigo-400/30">{p.responses.map(reply => <li key={reply.id}>
                        <p>{reply.message}{reply.byName && ` · ${reply.byName}`} <span className="text-text-secondary">· {formatDateTime(reply.at)}</span></p>
                        {reply.reason && <ReadMore label={reply.message} text={reply.reason} />}
                    </li>)}</ul></details>}
                {!!p.testReviews?.length && <details className="rounded-xl border border-border-subtle px-3 py-2.5 text-sm"><summary className="cursor-pointer font-semibold">Test reviews</summary>
                    <ul className="mt-2 space-y-1">{p.testReviews.map(review => <li key={review.id}>
                        {review.reviewer_name} · {REVIEW[review.state]}{review.review_reason && <ReadMore label={`Test response from ${review.reviewer_name}`} text={review.review_reason} />}
                        {action === 'request' && review.revision && <button type="button" className={`${BTN_GHOST} ml-2`}
                            onClick={() => setOpen({ memberId: p.memberId, step: 'request', testReview: review })}>Revise test approval</button>}
                    </li>)}</ul>
                </details>}
                {sharedLink?.memberId === p.memberId && p.stage === 'approval_granted' && <p className="flex flex-wrap items-center gap-2 break-all text-sm"><a href={sharedLink.url} className="text-primary underline" target="_blank" rel="noreferrer">Open the salary discussion link</a><CopyButton value={sharedLink.url} label="Copy salary discussion link" /></p>}
                <div className="flex flex-wrap gap-2">
                    {canEdit && <button type="button" className={action ? BTN_SECONDARY : BTN_PRIMARY} onClick={() => setOpen({ memberId: p.memberId, step: 'calculate' })}>{savedDraft ? 'Edit salary draft' : 'Open CTC calculator'}</button>}
                    {action && !(action === 'request' && needsChanges) && <button type="button" className={BTN_PRIMARY} disabled={action === 'share' && !savedDraft || action === 'loi' && !savedDraft && !packet?.breakup}
                        onClick={() => setOpen({ memberId: p.memberId, step: action })}>{actionLabel}</button>}
                    {p.stage === 'salary_pending' && packet?.salaryResponse === 'agreed' && <button type="button" className={BTN_PRIMARY} disabled={moving !== null} onClick={() => void complete(p)}>Mark salary discussion completed</button>}
                </div>
                {open?.memberId === p.memberId && (open.step === action || open.step === 'calculate' && canEdit) && <WorkflowForm key={`${p.memberId}:${open.step}:${open.testReview?.id ?? packet?.id}`} orgId={orgId} record={record}
                    position={p} fields={data.fields ?? DEFAULT_APPROVAL_FORM} ctcFields={data.ctcFields ?? DEFAULT_CTC_FORM} step={open.step} testReview={open.testReview}
                    upcomingMeetingAt={upcomingMeetingAt} onClose={() => setOpen(null)} onSaved={(url, warnings, test) => {
                        if (url) setSharedLink({ memberId: p.memberId, url });
                        if (warnings.length) notify(warnings.join(' '), 'error');
                        else notify(test ? 'Test approval sent.' : open.step === 'request' ? 'Approval request sent.' : open.step === 'calculate' ? 'Salary draft saved.' : open.step === 'share' ? 'Salary discussion scheduled. The annexure link is ready.' : 'LOI and annexure sent.', 'success');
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
    const [editing, setEditing] = useState(false);
    const [choice,setChoice] = useState<''|'uploaded'|'generated'>('');
    const both = !!letter.fileName && !!letter.generatedRevision;
    const source = both ? choice : letter.generatedRevision ? 'generated' : 'uploaded';
    const attachment = source === 'generated' ? 'Generated offer letter.pdf' : letter.fileName;
    const generatedUrl = '/api/candidates/generated-offer' + qs({orgId,offer:letter.offerId,pdf:1});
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
        const result = await api(path, { method: 'PATCH', json: { orgId, action: 'email_offer_letter', email: record.email, subject, message, source, revision:(source==='generated'?letter.generatedRevision:letter.uploadedRevision) ?? undefined } });
        setSending(false);
        if (result.ok) { setCompose(false); notify('Offer letter emailed.', 'success'); }
        else setError(result.error);
        onUploaded();
    }
    return <section aria-label="Offer letter" className="space-y-2 rounded-xl border border-border p-3 text-sm">
        <h5 className="font-semibold">Offer letter</h5>
        {letter.fileName && <a href={path} className="break-all font-medium text-primary underline">Download {letter.fileName}</a>}
        {letter.generatedRevision && <a href={generatedUrl} target="_blank" rel="noreferrer" className="block text-primary underline">Preview generated offer letter PDF</a>}
        {canUpload && !compose && (editing ? <FinalLetterEditor orgId={orgId} offer={letter.offerId} onClose={()=>setEditing(false)}
            onSaved={()=>{setEditing(false); onUploaded(); notify('Generated offer letter saved','success');}}/>
            : <button type="button" className={BTN_SECONDARY} disabled={busy || sending || letter.emailState==='pending'} onClick={()=>setEditing(true)}>{letter.generatedRevision?'Edit generated offer letter':'Generate offer letter'}</button>)}
        {canUpload && <form onSubmit={upload} className="flex flex-wrap items-end gap-2">
            <label className="min-w-0"><span className={LABEL}>Offer letter PDF (up to 4 MB)</span>
                <input className="block max-w-full text-sm" name="file" type="file" accept="application/pdf,.pdf" required disabled={busy || sending || letter.emailState === 'pending'} />
            </label>
            <button type="submit" className={BTN_SECONDARY} disabled={busy || sending || letter.emailState === 'pending'}>{busy ? 'Uploading…' : letter.fileName ? 'Replace offer letter' : 'Upload offer letter'}</button>
        </form>}
        {letter.emailedAt && <p role="status">Emailed {formatDateTime(letter.emailedAt)}</p>}
        {(letter.emailState === 'pending' || letter.emailState === 'unknown') && <p role="status">Email delivery {letter.emailState === 'pending' ? 'pending' : 'unconfirmed'}. Check the sent mailbox before sending another copy.</p>}
        {canUpload && both && !letter.emailState && <label className="block"><span className={LABEL}>PDF to email</span>
            <select aria-label="PDF to email" className={INPUT} value={choice} disabled={compose||sending} onChange={e=>setChoice(e.target.value as typeof choice)}>
            <option value="">Choose an attachment</option><option value="uploaded">Uploaded · {letter.fileName}</option><option value="generated">Generated offer letter</option></select></label>}
        {canUpload && !editing && (letter.fileName || letter.generatedRevision) && !letter.emailState && (record.email ? compose ? (
            <form aria-label="Email offer letter" onSubmit={emailOffer} className="space-y-3">
                <p>To <strong>{record.email}</strong> · Attaching {attachment}</p>
                <label className="block"><span className={LABEL}>Subject</span><input required maxLength={200} value={subject} className={INPUT} onChange={e => setSubject(e.target.value)} disabled={sending} /></label>
                <label className="block"><span className={LABEL}>Message</span><textarea required maxLength={8000} rows={6} value={message} className={INPUT} onChange={e => setMessage(e.target.value)} disabled={sending} /></label>
                <div className="flex gap-2"><button type="button" className={BTN_GHOST} disabled={sending} onClick={() => setCompose(false)}>Cancel</button>
                    <button type="submit" className={BTN_PRIMARY} disabled={sending || busy}>{sending ? 'Sending…' : 'Send email'}</button></div>
            </form>
        ) : <button type="button" className={BTN_PRIMARY} disabled={busy || !source} onClick={openEmail}>Send offer letter</button> : <p>Add the candidate’s email address before sending.</p>)}
        {error && <p role="alert" className="text-error">{error}</p>}
    </section>;
}

type LetterPreview = Awaited<ReturnType<typeof approvalLetter>>;
type Teams = Record<'hr' | 'tech', { id: string; name: string }[]>;

function WorkflowForm({ orgId, record, position: p, fields, ctcFields, step, testReview, upcomingMeetingAt, onClose, onSaved }: {
    orgId: string; record: CandidateRecord; position: ApprovalPosition; fields: ApprovalFormField[]; ctcFields: CtcField[]; step: Step;
    testReview?: TestReview;
    upcomingMeetingAt: string | null;
    onClose: () => void; onSaved: (url: string | undefined, warnings: string[], test: boolean) => void;
}) {
    const id = useId();
    const dialog = useRef<HTMLDialogElement>(null);
    const [packet] = useState(p.packet);
    const [details, setDetails] = useState<ApprovalDetails>(() => {
        const saved = testReview?.revision?.details ?? packet?.details;
        const proposedCtc = saved?.proposedCtc ?? (p.defaults.proposedCtc || String(record.expectedAnnualCtc ?? ''));
        return {
            ...Object.fromEntries(Object.keys(APPROVAL_FIELDS).map(key => [key, ''])), ...p.defaults,
            candidateName: record.fullName, previousSalary: String(record.currentInhand ?? ''), previousCtc: String(record.currentAnnualCtc ?? ''),
            ...saved, proposedCtc, joiningCtcMonthly: saved?.joiningCtcMonthly ?? monthlyCtc(proposedCtc),
        } as ApprovalDetails;
    });
    const [reviewer, setReviewer] = useState<string | null>(null);
    const [teams, setTeams] = useState<Teams | null>(null);
    const [teamError, setTeamError] = useState('');
    const [email, setEmail] = useState(true);
    const [whatsapp, setWhatsapp] = useState(false);
    const [meetingAt, setMeetingAt] = useState('');
    const [payrollConfirmed, setPayrollConfirmed] = useState(false);
    const [salary, setSalary] = useState(() => salaryDraft(details, packet));
    const [preview, setPreview] = useState<LetterPreview | null>(null);
    const [edits,setEdits]=useState<MessageEdits>({});
    const [outreach,setOutreach]=useState<OutreachSettings|null>(null);
    const [letter, setLetter] = useState('');
    const [joiningDate, setJoiningDate] = useState('');
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);

    useEffect(() => {
        const popup = dialog.current;
        popup?.showModal();
        return () => popup?.close();
    }, []);

    useEffect(() => {
        const controller = new AbortController();
        const signal = controller.signal;
        if (step !== 'calculate') void api<{settings:OutreachSettings}>('/api/candidates/outreach/settings'+qs({orgId}),{signal}).then(res=>{
            if(res.ok && !signal.aborted)setOutreach(res.data.settings);
        });
        if (step === 'loi') void api<LetterPreview>(`${PATH}${qs({ orgId, view: 'letter', memberId: p.memberId })}`, { signal })
            .then(res => {
                if (signal.aborted) return;
                if (!res.ok) { setError(res.error); return; }
                setPreview(res.data);
                setLetter(res.data.letter);
                setJoiningDate(res.data.joiningDate);
            });
        if (step === 'request' && !p.routing) void api<Teams>(`${PATH}${qs({ orgId, view: 'teams' })}`, { signal })
            .then(res => { if (!signal.aborted) { if (res.ok) setTeams(res.data); else setTeamError(res.error); } });
        return () => controller.abort();
    }, [orgId, p.memberId, p.routing, step]);

    const calculation = step === 'calculate' ? salaryCalculation(salary) : null;
    const netHike = salaryHike(details.previousSalary, details.proposedSalary);
    const previousReviewerId = testReview?.revision?.reviewerId;
    const previousTeam = previousReviewerId && (['hr', 'tech'] as const).find(team => teams?.[team].some(person => person.id === previousReviewerId));
    let defaultRecipient = 'raiser';
    if (p.routing) defaultRecipient = !p.routing.choose && p.routing.options[0] ? `route:${p.routing.options[0].id}` : '';
    else if (testReview) defaultRecipient = previousTeam ? `${previousTeam}:${previousReviewerId}` : '';
    const recipient = reviewer ?? defaultRecipient;
    const [group, reviewerId] = recipient.split(':');
    const teamTest = step === 'request' && (group === 'hr' || group === 'tech');
    const reviewReason = testReview?.review_reason ?? (packet?.state === 'changes' || packet?.state === 'rejected' ? packet.reviewReason : null);
    const heading = { request: 'Candidate approval details', calculate: 'Salary Discussion · CTC calculator',
        share: 'Schedule salary discussion', loi: 'LOI and salary annexure' }[step];

    async function submit(event: FormEvent) {
        event.preventDefault();
        if (busy || step === 'request' && !recipient || step === 'calculate' && (!calculation || calculation.issue) || step === 'loi' && !preview) return;
        const channels = { email, whatsapp };
        const draftId = packet?.salaryDraft?.id ?? null;
        const input = step === 'request' ? { details, target: group, reviewerId, channels }
            : step === 'calculate' ? { draftId, compensation: calculation?.compensation }
            : step === 'share' ? { draftId, ...(upcomingMeetingAt ? {} : { meetingAt }), email, payrollConfirmed }
            : { draftId: preview!.draftId, letter, joiningDate, channels };
        setBusy(true); setError('');
        const res = await api<{ url?: string; warnings: string[] }>(PATH, {
            json: { orgId, memberId: p.memberId, edits, latestId: preview?.approvalId ?? packet?.id ?? null, action: step === 'calculate' ? 'draft' : step, ...input },
        });
        setBusy(false);
        if (res.ok) onSaved(res.data.url, res.data.warnings, teamTest);
        else setError(res.error);
    }

    return <dialog ref={dialog} aria-labelledby={id} aria-modal="true"
        className={`m-auto w-[calc(100%-1rem)] overflow-hidden rounded-2xl border border-indigo-200/60 bg-surface text-text-primary shadow-2xl backdrop:bg-slate-950/60 sm:w-[calc(100%-2rem)] dark:border-indigo-400/20 ${step === 'calculate'
            ? 'h-[min(calc(94dvh/var(--app-zoom,1)),60rem)] max-w-[90rem]' : 'h-[min(calc(92dvh/var(--app-zoom,1)),56rem)] max-w-[78rem]'}`}
        onKeyDown={e => { if (e.key === 'Escape') e.stopPropagation(); }}
        onCancel={e => { e.preventDefault(); if (!busy) onClose(); }}>
        <form onSubmit={submit} aria-labelledby={id} className="flex h-full min-h-0 flex-col">
            <header className="flex items-start justify-between gap-3 border-b border-border-subtle bg-indigo-50/70 px-4 py-3 sm:px-6 dark:bg-indigo-400/10">
                <div><h3 id={id} className="font-display text-lg font-semibold">{heading}</h3><p className="text-sm text-text-secondary">{record.fullName} · {p.title}</p></div>
                <button type="button" className={BTN_GHOST} aria-label="Close" onClick={onClose} disabled={busy}><X aria-hidden className="size-5" /></button>
            </header>
            <fieldset disabled={busy} className={`min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3 sm:px-6 ${step === 'calculate' ? 'bg-slate-50/75 dark:bg-slate-950/20' : ''}`}>
                {step === 'request' && <>
                    {reviewReason && <div className="rounded-xl border border-border-subtle bg-surface-elevated p-3 text-sm">
                        <p className="font-semibold">Reviewer’s notes</p>
                        <p className="mt-1 whitespace-pre-wrap break-words text-text-secondary">{reviewReason}</p>
                    </div>}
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
                                    : key === 'reason' ? <textarea className={INPUT} maxLength={2000} required={required} value={details[key] ?? ''} onChange={e => change(e.target.value)} />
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
                    <label className="block text-sm"><span className={LABEL}>Send approval to</span><select className={INPUT} value={recipient} onChange={e => setReviewer(e.target.value)}>
                        {p.routing ? <>
                            <option value="" disabled>Select the candidate approver</option>
                            {p.routing.options.map(o => <option key={o.id} value={`route:${o.id}`}>{o.role} · {o.name}</option>)}
                        </> : testReview ? <option value="" disabled>Select a test reviewer</option> : <option value="raiser">Requisition raiser · {p.raiser ?? 'No requester recorded'}</option>}
                        {!p.routing && teams && (['hr', 'tech'] as const).map(team => <optgroup key={team} label={team === 'hr' ? 'HR team (test)' : 'Tech team (test)'}>
                            {teams[team].map(person => <option key={person.id} value={`${team}:${person.id}`}>{person.name}</option>)}
                        </optgroup>)}
                    </select></label>
                    {p.routing?.missingHod && <p className="text-sm text-text-secondary">No active department HOD is configured.</p>}
                    {p.routing?.options.length === 0 && <p role="status">Ask HR Configs to check the assigned reviewer.</p>}
                    {!p.routing && !teams && <p role="status" className="text-sm text-text-secondary">{teamError || 'Loading HR and Tech members…'}</p>}
                    {teamTest && <p className="text-sm text-text-secondary">The selected reviewer receives a personal link. If they approve, the candidate moves to Approval Granted.</p>}
                </>}
                {step === 'calculate' && <SalaryCalculator draft={salary} onChange={setSalary} approved={details} fields={ctcFields} />}
                {step === 'share' && <>
                    {upcomingMeetingAt ? <p className="text-sm">Meeting scheduled for <strong>{meetingTime(upcomingMeetingAt)} IST</strong></p>
                        : <label className="block text-sm"><span className={LABEL}>Meeting date and time (IST)</span>
                            <input className={INPUT} required type="datetime-local" value={meetingAt} onChange={e => setMeetingAt(e.target.value)} />
                        </label>}
                    {packet?.salaryDraft && <SalaryTotals lines={packet.salaryDraft.lines} />}
                    <label className="flex items-start gap-2 text-sm"><input type="checkbox" required checked={payrollConfirmed} onChange={e => setPayrollConfirmed(e.target.checked)} />
                        I checked the work site, wage category and payroll deductions for this breakdown.</label>
                </>}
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
                {step !== 'calculate' && <div className="flex flex-wrap gap-4 text-sm" role="group" aria-label="Delivery channels">
                    <label><input type="checkbox" checked={email} onChange={e => setEmail(e.target.checked)} /> Email{step === 'share' && ' the calendar invite and salary annexure to the candidate'}</label>
                    {step !== 'share' && <label><input type="checkbox" checked={whatsapp} onChange={e => setWhatsapp(e.target.checked)} /> WhatsApp</label>}
                </div>}
                {step!=='calculate' && (email || whatsapp) && <details><summary className="cursor-pointer text-sm font-semibold">Review message</summary>
                    <MessagePreviewEditor edits={edits} onChange={setEdits} disabled={busy} preview={{
                        values:{first_name:step==='request'?'[Reviewer first name]':record.fullName.split(' ')[0],full_name:step==='request'?'[Reviewer]':record.fullName,candidate_name:record.fullName,role:p.title,company:outreach?.companyName,
                            approval_link:'[Personal approval link]',loi_link:'[Personal LOI link]'},
                        whatsappTemplate:whatsapp && step!=='share'?outreach?.templates.find(t=>t.id===(step==='request'?'wa_candidate_approval':outreach.offer.loiTemplateId)):null,
                        emailTemplate:email?(step==='request'?{subject:teamTest?'Test candidate approval':'Candidate approval requested',body:teamTest?'You’ve been invited to test the candidate approval form.':'A candidate is awaiting your review.'}
                            :step==='share'?{subject:'Your salary discussion',body:'Your salary discussion is scheduled for '+(upcomingMeetingAt?meetingTime(upcomingMeetingAt):meetingAt.replace('T',' '))+'.'}
                            :{subject:'Letter of intent: '+p.title+' at '+(outreach?.companyName || 'Autopilot Offices'),body:'Please find your letter of intent and salary annexure below.'}):null,
                    }}/></details>}
                {error && <p role="alert" className="text-sm text-error">{error}</p>}
            </fieldset>
            <div className="flex shrink-0 flex-wrap justify-end gap-2 border-t border-border-subtle bg-surface px-4 py-3 sm:px-6">
                <button type="button" className={BTN_GHOST} disabled={busy} onClick={onClose}>Cancel</button>
                <button type="submit" className={BTN_PRIMARY} disabled={busy || step === 'calculate' && (!calculation || !!calculation.issue)
                    || (step === 'loi' || step === 'request') && !email && !whatsapp || step === 'loi' && !preview
                    || step === 'request' && (!recipient || group === 'raiser' && !p.raiser) || step === 'share' && (!packet?.salaryDraft || !payrollConfirmed)}>
                    {busy ? 'Saving…' : step === 'request' ? teamTest ? 'Test approval' : 'Send approval request'
                        : step === 'calculate' ? 'Save salary draft' : step === 'share' ? upcomingMeetingAt ? 'Share salary annexure' : 'Schedule meeting' : 'Send LOI and annexure'}
                </button>
            </div>
        </form>
    </dialog>;
}
