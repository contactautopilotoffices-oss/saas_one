'use client';

import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { APPROVAL_FIELDS, APPROVAL_TARGETS, salaryHike, type ApprovalDetails, type ApprovalPosition, type ApprovalTarget } from '@/backend/lib/candidates/candidate-approval-types';
import type { OfferConfig } from '@/backend/lib/candidates/outreach-settings';
import { OFFER_STATUS_LABELS, type CandidateRecord } from '@/backend/lib/candidates/types';
import { api, qs } from './api';
import { formatDateTime, formatInr } from './format';
import { ReadMore } from './CandidateOverview';
import { BTN_GHOST, BTN_PRIMARY, BTN_SECONDARY, CARD, CopyButton, INPUT, LABEL, Tag, useUi, WELL } from './ui';

type Calculator = Pick<OfferConfig, 'earnings' | 'deductions' | 'benefits'>;
type Workflow = { positions: ApprovalPosition[]; calculator: Calculator | null };
type Step = 'request' | 'share' | 'loi';
const PATH = '/api/candidates/approval-workflow';
const REVIEW = { pending: 'Awaiting approval', approved: 'Approved', rejected: 'Rejected', changes: 'Changes requested' };

export default function CandidateApproval({ orgId, record, nonce, activePosition, activeStage, onChanged }: {
    orgId: string; record: CandidateRecord; nonce: number; activePosition?: string; activeStage?: string; onChanged: () => void;
}) {
    const { notify } = useUi();
    const [data, setData] = useState<Workflow | null>(null);
    const [error, setError] = useState('');
    const [version, setVersion] = useState(0);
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
    if (!data?.positions.length && !error) return null;
    return <section aria-label="Approval, salary discussion and LOI" className={`${CARD} space-y-3 p-4`}>
        <h3 className="text-base font-semibold">Approval, salary discussion and LOI</h3>
        {error && <p role="alert" className="text-sm text-error">{error}</p>}
        {data?.positions.map(p => {
            const packet = p.packet;
            const action = p.stage === 'pending_approval' ? 'request' : p.stage === 'approval_granted' && packet?.state === 'approved' && data.calculator ? 'share'
                : p.stage === 'salary_completed' && packet?.salaryResponse === 'agreed' && (!p.loi || ['approved', 'pending', 'rejected', 'withdrawn'].includes(p.loi.status)) ? 'loi' : null;
            const actionLabel = action === 'request' ? packet?.state === 'changes' || packet?.state === 'rejected' ? 'Revise and resend approval' : packet?.state === 'pending' ? 'Resend approval request' : 'Request approval'
                : action === 'share' ? 'Share meeting link and salary annexure' : 'Send LOI';
            return <article key={p.memberId} className={`${WELL} space-y-3 p-3`}>
                <div className="flex flex-wrap items-center justify-between gap-2"><h4 className="font-semibold">{p.title}</h4><Tag>{p.stageName}</Tag></div>
                <dl className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-2">
                    <div><dt className={LABEL}>Requisition raised by</dt><dd>{p.raiser ?? 'No requisition requester recorded'}</dd></div>
                    <div><dt className={LABEL}>Candidate approval</dt><dd>{packet ? REVIEW[packet.state] : 'Awaiting request'}{packet?.reviewer && ` · ${packet.reviewer}`}{packet?.reviewedAt && ` · ${formatDateTime(packet.reviewedAt)}`}</dd>
                        {packet?.reviewReason && <dd><ReadMore label="the reviewer’s response" text={packet.reviewReason} /></dd>}</div>
                    <div><dt className={LABEL}>Candidate’s salary response</dt><dd>{packet?.salaryResponse === 'agreed' ? 'Agreed' : packet?.salaryResponse === 'changes' ? 'Requested changes'
                        : packet?.meetingUrl ? 'Link prepared · awaiting response' : 'Awaiting salary discussion link'}{packet?.salaryRespondedAt && ` · ${formatDateTime(packet.salaryRespondedAt)}`}</dd>
                        {packet?.salaryReason && <dd><ReadMore label="the candidate’s salary response" text={packet.salaryReason} /></dd>}</div>
                    <div><dt className={LABEL}>LOI status</dt><dd>{p.loi?.status === 'approved' ? 'Ready to send' : p.loi?.status === 'accepted' ? 'Accepted' : p.loi ? OFFER_STATUS_LABELS[p.loi.status] : 'Awaiting LOI'} </dd>
                        {p.loi?.reason && <dd><ReadMore label="the LOI response" text={p.loi.reason} /></dd>}</div>
                </dl>
                {p.offerLetter && (p.stage === 'offer' || p.offerLetter.fileName) && <OfferLetterUpload orgId={orgId} letter={p.offerLetter} record={record} role={p.title}
                    canUpload={p.stage === 'offer' && p.loi?.status === 'accepted'} onUploaded={() => setVersion(n => n + 1)} />}
                {!!p.responses?.length && <details className="text-sm"><summary className="cursor-pointer font-medium">Response history</summary>
                    <ul className="mt-2 space-y-2">{p.responses.map(reply => <li key={reply.id}>
                        <p>{reply.message}{reply.byName && ` · ${reply.byName}`} <span className="text-text-secondary">· {formatDateTime(reply.at)}</span></p>
                        {reply.reason && <ReadMore label={reply.message} text={reply.reason} />}
                    </li>)}</ul></details>}
                {sharedLink?.memberId === p.memberId && p.stage === 'approval_granted' && <p className="flex flex-wrap items-center gap-2 break-all text-sm"><a href={sharedLink.url} className="text-primary underline" target="_blank" rel="noreferrer">Open the salary discussion link</a><CopyButton value={sharedLink.url} label="Copy salary discussion link" /></p>}
                {action && open?.memberId !== p.memberId && <button type="button" className={BTN_SECONDARY} onClick={() => setOpen({ memberId: p.memberId, step: action })}>{actionLabel}</button>}
                {p.stage === 'salary_pending' && packet?.salaryResponse === 'agreed' && <button type="button" className={BTN_PRIMARY} disabled={moving !== null} onClick={() => void complete(p)}>Mark salary discussion completed</button>}
                {open?.memberId === p.memberId && open.step === action && <WorkflowForm key={`${p.memberId}:${action}:${packet?.id}`} orgId={orgId} record={record}
                    position={p} step={open.step} calculator={data.calculator} onClose={() => setOpen(null)} onSaved={(url, warnings) => {
                        if (url) setSharedLink({ memberId: p.memberId, url });
                        if (warnings.length) notify(warnings.join(' '), 'error');
                        else notify(open.step === 'request' ? 'Approval request sent.' : open.step === 'share' ? 'Salary discussion link ready.' : 'LOI sent.', 'success');
                        setOpen(null); setVersion(n => n + 1); onChanged();
                    }} />}
            </article>;
        })}
    </section>;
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

const amountFields = new Set(['previousSalary', 'proposedSalary', 'previousCtc', 'proposedCtc', 'budgetMin', 'budgetMax', 'vendorFee']);
const detailKeys = Object.keys(APPROVAL_FIELDS) as (keyof ApprovalDetails)[];

function WorkflowForm({ orgId, record, position: p, step, calculator, onClose, onSaved }: {
    orgId: string; record: CandidateRecord; position: ApprovalPosition; step: Step; calculator: Calculator | null;
    onClose: () => void; onSaved: (url: string | undefined, warnings: string[]) => void;
}) {
    const id = useId();
    const [details, setDetails] = useState<ApprovalDetails>(() => p.packet?.details ?? {
        ...Object.fromEntries(detailKeys.map(key => [key, ''])), ...p.defaults,
        candidateName: record.fullName, previousSalary: String(record.currentInhand ?? ''), previousCtc: String(record.currentAnnualCtc ?? ''),
        proposedSalary: String(record.expectedInhand ?? ''), proposedCtc: p.defaults.proposedCtc || String(record.expectedAnnualCtc ?? ''),
    } as ApprovalDetails);
    const [target, setTarget] = useState<ApprovalTarget>('raiser');
    const [hikeDraft, setHikeDraft] = useState<string | null>(null);
    const [reviewerId, setReviewerId] = useState('');
    type Teams = Record<'hr' | 'tech', { id: string; name: string }[]>;
    const [teams, setTeams] = useState<Teams | null>(null);
    const [email, setEmail] = useState(true);
    const [whatsapp, setWhatsapp] = useState(false);
    const [meetingUrl, setMeetingUrl] = useState(p.packet?.meetingUrl ?? '');
    const [breakup, setBreakup] = useState<Record<string, number>>(p.packet?.breakup ?? {});
    const [letter, setLetter] = useState<string | null>(null);
    const [joiningDate, setJoiningDate] = useState(p.packet?.details.joiningDate ?? '');
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);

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
    const totals = calculator ? { gross: calculator.earnings.reduce((acc, key) => acc + (breakup[key] ?? 0), 0),
        deductions: calculator.deductions.reduce((acc, key) => acc + (breakup[key] ?? 0), 0),
        benefits: calculator.benefits.reduce((acc, key) => acc + (breakup[key] ?? 0), 0) } : null;
    const submit = async (event: FormEvent) => {
        event.preventDefault();
        setBusy(true); setError('');
        const channels = { email, whatsapp };
        const input = step === 'request' ? { details, target, reviewerId: reviewerId || undefined, channels }
            : step === 'share' ? { meetingUrl, breakup, email } : { letter, joiningDate, channels };
        const res = await api<{ url?: string; warnings: string[] }>(PATH, { json: { orgId, memberId: p.memberId, latestId: p.packet?.id ?? null, action: step, ...input } });
        setBusy(false);
        if (res.ok) onSaved(res.data.url, res.data.warnings);
        else setError(res.error);
    };
    const heading = step === 'request' ? 'Candidate approval details' : step === 'share' ? 'Salary discussion and CTC calculator' : 'Edit and send letter of intent';
    return <form onSubmit={submit} aria-labelledby={id} className={`${CARD} space-y-4 p-3`}>
        <h5 id={id} className="font-semibold">{heading}</h5>
        <fieldset disabled={busy} className="space-y-3">
            {step === 'request' && <>
                <div className="grid gap-3 sm:grid-cols-2">
                    {detailKeys.map(key => {
                        const change = (value: string) => {
                            if (key === 'previousCtc' || key === 'proposedCtc') setHikeDraft(null);
                            setDetails(d => ({ ...d, [key]: value }));
                        };
                        return <label key={key} className="block min-w-0 text-sm"><span className={LABEL}>{APPROVAL_FIELDS[key]}</span>
                            {key === 'hiringType' ? <select className={INPUT} value={details[key]} onChange={e => change(e.target.value)}><option value="">Choose hiring type</option><option>Internal</option><option>External</option></select>
                                : ['remarks', 'profile', 'replacement'].includes(key) ? <textarea className={INPUT} maxLength={2000} required={key === 'profile'} value={details[key]} onChange={e => change(e.target.value)} />
                                : <input className={INPUT} type={amountFields.has(key) ? 'number' : key === 'joiningDate' ? 'date' : 'text'} min={amountFields.has(key) ? 0 : undefined}
                                    step={amountFields.has(key) ? '0.01' : undefined} required={key === 'candidateName' || key === 'proposedCtc'} value={details[key]} onChange={e => change(e.target.value)} />}
                        </label>;
                    })}
                    <label className="block text-sm"><span className={LABEL}>CTC hike (%)</span><input type="number" min="-99.99" step="0.01" className={INPUT} value={hikeDraft ?? (hike === null ? '' : Number(hike.toFixed(2)))}
                        disabled={Number(details.previousCtc) <= 0} onChange={e => {
                            const value = e.target.value;
                            setHikeDraft(value);
                            if (value !== '') setDetails(d => ({ ...d, proposedCtc: (Number(d.previousCtc) * (1 + Number(value) / 100)).toFixed(2) }));
                        }} /></label>
                </div>
                <label className="block text-sm"><span className={LABEL}>Send approval to</span><select className={INPUT} value={target} onChange={e => { setTarget(e.target.value as ApprovalTarget); setReviewerId(''); }}>
                    {Object.entries(APPROVAL_TARGETS).map(([key, name]) => <option key={key} value={key}>{key === 'raiser' ? p.raiser ? `${name} · ${p.raiser}` : name : `${name} (test)`}</option>)}</select></label>
                {target !== 'raiser' && <label className="block text-sm"><span className={LABEL}>Test reviewer</span><select className={INPUT} required value={reviewerId} onChange={e => setReviewerId(e.target.value)}>
                    <option value="">{!teams ? 'Loading team…' : teams[target].length ? 'Select an active team member' : 'No active team members'}</option>
                    {teams?.[target].map(person => <option key={person.id} value={person.id}>{person.name}</option>)}
                </select></label>}
            </>}
            {step === 'share' && calculator && totals && <>
                <label className="block text-sm"><span className={LABEL}>Meeting link</span><input className={INPUT} required type="url" placeholder="https://…" value={meetingUrl} onChange={e => setMeetingUrl(e.target.value)} /></label>
                <p className="text-sm">{details.previousCtc && <>Previous annual CTC <strong>{formatInr(Number(details.previousCtc))}</strong> · </>}
                    Approved annual CTC <strong>{formatInr(Number(details.proposedCtc))}</strong>{hike !== null && ` · ${hike.toFixed(1)}% hike`}</p>
                {([['Monthly earnings', calculator.earnings], ['Monthly deductions', calculator.deductions], ['Annual benefits', calculator.benefits]] as const).map(([label, rows]) => <fieldset key={label} className="grid grid-cols-2 gap-2 pt-1"><legend className="text-sm font-medium">{label}</legend>
                    {rows.map(key => <label key={key} className="text-sm"><span className={LABEL}>{key} (₹)</span><input className={INPUT} type="number" min={0} step="0.01" value={breakup[key] ?? ''}
                        onChange={e => setBreakup(b => ({ ...b, [key]: Number(e.target.value) }))} /></label>)}</fieldset>)}
                <p className="text-sm">Annual CTC <strong>{formatInr(totals.gross * 12 + totals.benefits)}</strong> · Estimated monthly take-home <strong>{formatInr(totals.gross - totals.deductions)}</strong></p>
            </>}
            {step === 'loi' && (letter === null ? !error && <p role="status">Loading LOI template…</p> : <>
                <label className="block text-sm"><span className={LABEL}>Joining date</span><input type="date" className={INPUT} required value={joiningDate} onChange={e => setJoiningDate(e.target.value)} /></label>
                <label className="block text-sm"><span className={LABEL}>Letter of intent</span><textarea rows={12} required minLength={20} maxLength={20000} className={INPUT} value={letter} onChange={e => setLetter(e.target.value)} /></label>
            </>)}
            <div className="flex flex-wrap gap-4 text-sm" role="group" aria-label="Delivery channels">
                <label><input type="checkbox" checked={email} onChange={e => setEmail(e.target.checked)} /> Email{step === 'share' && ' the link to the candidate'}</label>
                {step !== 'share' && <label><input type="checkbox" checked={whatsapp} onChange={e => setWhatsapp(e.target.checked)} /> WhatsApp</label>}
            </div>
        </fieldset>
        {error && <p role="alert" className="text-sm text-error">{error}</p>}
        <div className="flex flex-wrap justify-end gap-2"><button type="button" className={BTN_GHOST} disabled={busy} onClick={onClose}>Cancel</button>
            <button type="submit" className={BTN_PRIMARY} disabled={busy || step !== 'share' && !email && !whatsapp || step === 'loi' && letter === null || step === 'request' && target !== 'raiser' && !reviewerId}>
                {busy ? 'Saving…' : step === 'request' ? 'Send approval request' : step === 'share' ? 'Create salary discussion link' : 'Send LOI'}
            </button></div>
    </form>;
}
