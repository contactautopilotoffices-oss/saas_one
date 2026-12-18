'use client';

import { useState, type ReactNode } from 'react';
import { Banknote, Check, ChevronLeft, Clock, Send, UserRound, Users, X } from 'lucide-react';
import { cn } from '@/backend/lib/utils';
import { Button } from '@/frontend/components/ui/button';
import { claimRef } from '@/frontend/lib/notifications/reimbursementTemplates';
import PersonIdentity from '@/frontend/components/shared/PersonIdentity';
import { amountInPaise, type Claim, type ClaimStep, type Person, type RoutePreview } from '@/frontend/lib/reimbursements/monthly';

export type ListedClaim = Claim & { can_pay?: boolean; my_turn?: boolean };

export const inr = (amount: number) => `₹${amount.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
export const claimTotal = (claim: Pick<Claim, 'expenses'>) => claim.expenses.reduce((sum, row) => sum + amountInPaise(row.amount), 0) / 100;
const dayFormat = new Intl.DateTimeFormat('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
const timeFormat = new Intl.DateTimeFormat('en-IN', { day: '2-digit', month: 'short', hour: 'numeric', minute: '2-digit' });
const monthFormat = new Intl.DateTimeFormat('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });
export const day = (value?: string | null) => value ? dayFormat.format(new Date(value)) : '';
const when = (value?: string | null) => value ? timeFormat.format(new Date(value)) : '';
export const claimMonthLabel = (month: string) => monthFormat.format(new Date(`${month.slice(0, 7)}-01T00:00:00Z`));
/** People's names, each clickable to show who they are. */
export const People = ({ people, joiner = ', ' }: { people?: Person[]; joiner?: string }) =>
    <>{(people ?? []).map((person, index) => <span key={person.id}>{index ? joiner : ''}<PersonIdentity userId={person.id} name={person.full_name} /></span>)}</>;
export const initials = (name?: string | null) => (name || 'Employee').split(/\s+/).filter(Boolean).slice(0, 2).map(part => part[0]?.toUpperCase()).join('');
const thClass = 'px-4 py-3 text-xs font-medium text-[var(--reimb-table-text)]';
const rowClass = 'cursor-pointer transition-colors hover:bg-surface-elevated/60 [&>*]:border-t [&>*]:border-[var(--reimb-divider)] [&>*]:py-4';

const STATUS: Record<string, { label: string; style: string }> = {
    draft: { label: 'Draft', style: 'border-slate-200 bg-[#F1F5F9] text-[#334155] dark:border-slate-700 dark:bg-slate-800/60 dark:text-slate-300' },
    submitted: { label: 'In review', style: 'border-amber-200 bg-[#FEF3C7] text-[#92400E] dark:border-amber-900 dark:bg-amber-950/50 dark:text-amber-300' },
    approved: { label: 'Approved', style: 'border-sky-200 bg-[#E0F2FE] text-[#075985] dark:border-sky-900 dark:bg-sky-950/50 dark:text-sky-300' },
    rejected: { label: 'Rejected', style: 'border-rose-200 bg-[#FFE4E6] text-[#9F1239] dark:border-rose-900 dark:bg-rose-950/50 dark:text-rose-300' },
    paid: { label: 'Paid', style: 'border-emerald-200 bg-[#D1FAE5] text-[#065F46] dark:border-emerald-900 dark:bg-emerald-950/50 dark:text-emerald-300' },
};

export function StatusChip({ status, className }: { status: string; className?: string }) {
    const item = STATUS[status] ?? STATUS.draft;
    return <span className={cn('inline-flex whitespace-nowrap rounded-full border px-2.5 py-[3px] text-xs font-semibold', item.style, className)}>{item.label}</span>;
}

/** When the claim reached the step it is on now. */
export function waitingSince(claim: ListedClaim): string | null {
    const steps = claim.approval_steps ?? [];
    const current = claim.current_step ?? 0;
    if (claim.status === 'approved') return steps[steps.length - 1]?.acted_at ?? claim.submitted_at ?? null;
    if (claim.status === 'submitted' && current > 0) return steps[current - 1]?.acted_at ?? claim.submitted_at ?? null;
    return claim.submitted_at ?? null;
}

export function waitingFor(claim: ListedClaim) {
    const since = waitingSince(claim);
    if (!since) return '';
    const days = Math.floor((Date.now() - new Date(since).getTime()) / 86_400_000);
    return days <= 0 ? 'Today' : days === 1 ? '1 day' : `${days} days`;
}

/** Where a claim is right now, as a main line and a smaller second line. */
export function whereNow(claim: ListedClaim): { main: ReactNode; sub: string; tone?: 'bad' } {
    const steps = claim.approval_steps ?? [];
    const step = steps[claim.current_step ?? 0];
    switch (claim.status) {
        case 'draft': return { main: 'Not submitted yet', sub: `${claim.expenses.length} ${claim.expenses.length === 1 ? 'expense' : 'expenses'} saved as a draft` };
        case 'submitted': return {
            main: claim.expense_evidence_requests?.some(item => !item.response) ? 'Supporting documents requested'
                : <>Waiting for <strong>{step?.name || 'approval'}</strong>{step?.approvers?.length ? <> (<People people={step.approvers} />)</> : ''}</>,
            sub: `Step ${(claim.current_step ?? 0) + 1} of ${steps.length || 1}${waitingSince(claim) ? ` · since ${day(waitingSince(claim))}` : ''}`,
        };
        case 'approved': return {
            main: <>Waiting for <strong>payment</strong> by {claim.payers?.length ? <People people={claim.payers} /> : 'Accounts'}</>,
            sub: `All ${steps.length} step${steps.length === 1 ? '' : 's'} approved${waitingSince(claim) ? ` · ${day(waitingSince(claim))}` : ''}`,
        };
        case 'rejected': return {
            main: <>Rejected{step ? <> at <strong>{step.name}</strong></> : ''}{step?.acted_by_name ? <> by <PersonIdentity userId={step.acted_by} name={step.acted_by_name} /></> : ''}</>,
            sub: claim.rejection_reason ? `“${claim.rejection_reason}”` : '', tone: 'bad',
        };
        default: return { main: <>Paid{claim.paid_by_user?.full_name ? <> by <PersonIdentity userId={claim.paid_by_user.id} name={claim.paid_by_user.full_name} /></> : ''}</>, sub: day(claim.paid_at) };
    }
}

export function BackLink({ label, onClick }: { label: string; onClick: () => void }) {
    return <button type="button" onClick={onClick} className="inline-flex min-h-11 items-center gap-1.5 self-start text-sm font-semibold text-primary hover:underline">
        <ChevronLeft className="size-4" /> {label}
    </button>;
}

export function FilterChips<T extends string>({ value, options, onChange }: { value: T; options: [T, string][]; onChange: (value: T) => void }) {
    return <div role="group" aria-label="Filter claims" className="flex flex-wrap gap-1">
        {options.map(([key, text]) => <button key={key} type="button" aria-pressed={value === key} onClick={() => onChange(key)}
            className={cn('min-h-9 rounded-full px-3 text-[13px] transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary',
                value === key ? 'bg-[var(--reimb-chip-on)] font-semibold text-[var(--reimb-heading)]' : 'font-medium text-[var(--reimb-quiet)] hover:bg-surface-elevated hover:text-text-primary')}>{text}</button>)}
    </div>;
}

/** The employee's own claims, one row per month. */
export function MyClaimsTable({ claims, onOpen }: { claims: ListedClaim[]; onOpen: (claim: ListedClaim) => void }) {
    return <div className="overflow-x-auto">
        <table className="w-full min-w-[880px] border-separate border-spacing-0 text-left text-sm">
            <thead className="bg-surface-elevated"><tr>
                <th scope="col" className={cn(thClass, 'w-[20%] pl-5')}>Claim</th>
                <th scope="col" className={cn(thClass, 'w-[10%]')}>Expenses</th>
                <th scope="col" className={cn(thClass, 'w-[13%] text-right')}>Amount</th>
                <th scope="col" className={cn(thClass, 'w-[13%]')}>Status</th>
                <th scope="col" className={cn(thClass, 'w-[34%]')}>Where it is now</th>
                <th scope="col" className={cn(thClass, 'w-[10%] pr-5')}><span className="sr-only">Open</span></th>
            </tr></thead>
            <tbody>
                {claims.map(claim => {
                    const now = whereNow(claim);
                    return <tr key={claim.id} id={`claim-${claim.id}`} onClick={() => onOpen(claim)} className={rowClass}>
                        <th scope="row" className="pl-5 pr-4 font-normal">
                            <div className="font-semibold text-text-primary">{claimMonthLabel(claim.month)}</div>
                            <div className="mt-1 font-mono text-xs text-text-secondary">{claimRef(claim.month, claim.id)}</div>
                        </th>
                        <td className="px-4 text-text-secondary">{claim.expenses.length}</td>
                        <td className="px-4 text-right font-semibold tabular-nums text-text-primary">{inr(claimTotal(claim))}</td>
                        <td className="px-4"><StatusChip status={claim.status} /></td>
                        <td className="px-4 text-text-primary">
                            <div>{now.main}</div>
                            {now.sub && <div className={cn('text-xs', now.tone === 'bad' ? 'text-rose-700 dark:text-rose-300' : 'text-text-secondary')}>{now.sub}</div>}
                        </td>
                        <td className="pl-4 pr-5 text-right">
                            <button type="button" className="text-[13px] font-bold text-primary hover:underline" onClick={event => { event.stopPropagation(); onOpen(claim); }}>
                                {claim.status === 'draft' ? 'Continue' : 'Open'}<span className="sr-only"> {claimMonthLabel(claim.month)} claim</span>
                            </button>
                        </td>
                    </tr>;
                })}
            </tbody>
        </table>
    </div>;
}

/** Claims of other employees: for approvers, payers and admins. */
export function TeamClaimsTable({ claims, onOpen }: { claims: ListedClaim[]; onOpen: (claim: ListedClaim) => void }) {
    return <div className="overflow-x-auto">
        <table className="w-full min-w-[900px] border-separate border-spacing-0 text-left text-sm">
            <thead className="bg-surface-elevated"><tr>
                <th scope="col" className={cn(thClass, 'w-[24%] pl-5')}>Employee</th>
                <th scope="col" className={cn(thClass, 'w-[15%]')}>Claim</th>
                <th scope="col" className={cn(thClass, 'w-[12%] text-right')}>Amount</th>
                <th scope="col" className={cn(thClass, 'w-[25%]')}>Stage</th>
                <th scope="col" className={cn(thClass, 'w-[10%]')}>Waiting</th>
                <th scope="col" className={cn(thClass, 'w-[14%] pr-5')}><span className="sr-only">Open</span></th>
            </tr></thead>
            <tbody>
                {claims.map(claim => {
                    const steps = claim.approval_steps ?? [];
                    const step = steps[claim.current_step ?? 0];
                    const actionable = claim.my_turn || claim.can_pay;
                    const stage = claim.status === 'submitted' && claim.expense_evidence_requests?.some(item => !item.response) ? 'Waiting for documents'
                        : claim.my_turn ? `Your step · ${step?.name ?? 'Approval'} (${(claim.current_step ?? 0) + 1} of ${steps.length})`
                        : claim.can_pay ? 'Ready to pay'
                            : claim.status === 'submitted' ? `With ${step?.name ?? 'approver'} (${(claim.current_step ?? 0) + 1} of ${steps.length})` : null;
                    const waiting = ['submitted', 'approved'].includes(claim.status) ? waitingFor(claim) : '';
                    return <tr key={claim.id} id={`claim-${claim.id}`} onClick={() => onOpen(claim)} className={cn(rowClass, actionable && 'bg-amber-50/40 dark:bg-amber-950/10')}>
                        <th scope="row" className="pl-5 pr-4 font-normal">
                            <div className="flex items-center gap-2.5">
                                <span className="grid size-9 shrink-0 place-items-center rounded-full bg-primary/10 text-[13px] font-bold text-primary">{initials(claim.requester?.full_name)}</span>
                                <div className="min-w-0"><div className="truncate font-bold text-text-primary"><PersonIdentity userId={claim.requester_id} name={claim.requester?.full_name || 'Employee'} /></div>
                                    {claim.property?.name && <div className="truncate text-xs text-text-secondary">{claim.property.name}</div>}</div>
                            </div>
                        </th>
                        <td className="px-4"><div className="font-semibold text-text-primary">{claimMonthLabel(claim.month)}</div><div className="mt-1 text-xs text-text-secondary">{claim.expenses.length} {claim.expenses.length === 1 ? 'expense' : 'expenses'}</div></td>
                        <td className="px-4 text-right font-semibold tabular-nums text-text-primary">{inr(claimTotal(claim))}</td>
                        <td className="px-4">{stage
                            ? <span className={cn('inline-flex rounded-full border px-2.5 py-[3px] text-xs font-semibold', claim.can_pay ? STATUS.approved.style : STATUS.submitted.style)}>{stage}</span>
                            : <StatusChip status={claim.status} />}</td>
                        <td className={cn('px-4', waiting && waiting !== 'Today' && waiting !== '1 day' ? 'font-semibold text-amber-700 dark:text-amber-300' : 'text-text-secondary')}>{waiting || '—'}</td>
                        <td className="pl-4 pr-5 text-right">
                            <Button type="button" size="sm" variant={actionable ? 'primary' : 'solid'} onClick={event => { event.stopPropagation(); onOpen(claim); }}>
                                {claim.my_turn ? 'Review' : claim.can_pay ? 'Pay' : 'Open'}<span className="sr-only"> {claim.requester?.full_name} {claimMonthLabel(claim.month)}</span>
                            </Button>
                        </td>
                    </tr>;
                })}
            </tbody>
        </table>
    </div>;
}

type Node = { key: string; title: ReactNode; who: ReactNode; state: 'done' | 'current' | 'todo' | 'failed'; note?: ReactNode; icon: typeof Clock };

function Timeline({ nodes }: { nodes: Node[] }) {
    return <ol className="relative">
        {nodes.map((node, index) => {
            const Icon = node.state === 'done' ? Check : node.state === 'failed' ? X : node.state === 'current' ? Clock : node.icon;
            return <li key={node.key} className="relative flex gap-3 pb-5 last:pb-0">
                {index < nodes.length - 1 && <span aria-hidden className={cn('absolute left-[15px] top-8 h-[calc(100%-2rem)] w-0.5', node.state === 'done' ? 'bg-emerald-300 dark:bg-emerald-800' : 'bg-border')} />}
                <span className={cn('relative z-10 grid size-8 shrink-0 place-items-center rounded-full border-2',
                    node.state === 'done' && 'border-emerald-600 bg-emerald-600 text-white',
                    node.state === 'current' && 'border-amber-500 bg-amber-50 text-amber-700 dark:bg-amber-950/50',
                    node.state === 'failed' && 'border-rose-600 bg-rose-600 text-white',
                    node.state === 'todo' && 'border-border bg-surface text-text-secondary')}>
                    <Icon className="size-4" />
                </span>
                <div className="min-w-0 pt-1">
                    <p className="text-sm font-bold text-text-primary">{node.title}
                        {node.state === 'current' && <span className="ml-2 rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-bold text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">Waiting here</span>}
                    </p>
                    <p className="text-[13px] text-text-secondary">{node.who}</p>
                    {node.note && <div className="mt-1 text-xs">{node.note}</div>}
                </div>
            </li>;
        })}
    </ol>;
}

/** Full approval path of a submitted claim: who it went to and who acted, step by step. */
export function ApprovalTracker({ claim, viewerId }: { claim: ListedClaim; viewerId?: string }) {
    const steps: ClaimStep[] = claim.approval_steps ?? [];
    const nodes: Node[] = [{
        key: 'submitted', icon: Send, state: claim.status === 'draft' ? 'todo' : 'done',
        title: 'Submitted', who: <>{claim.requester_id === viewerId ? 'By you' : <PersonIdentity userId={claim.requester_id} name={claim.requester?.full_name || 'Employee'} />}{claim.submitted_at ? ` · ${when(claim.submitted_at)}` : ''}</>,
    }];
    steps.forEach((step, index) => {
        const state: Node['state'] = step.status === 'approved' ? 'done' : step.status === 'rejected' ? 'failed'
            : step.status === 'pending' && claim.status === 'submitted' ? 'current' : 'todo';
        const mine = viewerId && step.approver_ids.includes(viewerId) && state === 'current';
        nodes.push({
            key: `step-${index}`, icon: step.type === 'manager' ? UserRound : Users, state,
            title: <>Step {index + 1} · {step.name}{mine && <span className="text-amber-700 dark:text-amber-300"> · you</span>}</>,
            who: step.acted_by_name ? <>{step.status === 'rejected' ? 'Rejected' : 'Approved'} by <PersonIdentity userId={step.acted_by} name={step.acted_by_name} /> · {when(step.acted_at)}</>
                : <>{(step.approvers?.length ?? 0) > 1 ? 'Any one of ' : ''}{step.approvers?.length ? <People people={step.approvers} /> : 'Not assigned'}</>,
            note: step.remarks ? <span className={cn('inline-block rounded-[var(--radius-sm)] px-2 py-1', step.status === 'rejected' ? 'bg-rose-50 text-rose-800 dark:bg-rose-950/40 dark:text-rose-300' : 'bg-surface-elevated text-text-secondary')}>“{step.remarks}”</span> : undefined,
        });
    });
    if (claim.status !== 'rejected') nodes.push({
        key: 'paid', icon: Banknote,
        state: claim.status === 'paid' ? 'done' : claim.status === 'approved' ? 'current' : 'todo',
        title: 'Payment',
        who: claim.status === 'paid'
            ? <>Paid by {claim.paid_by_user?.full_name ? <PersonIdentity userId={claim.paid_by_user.id} name={claim.paid_by_user.full_name} /> : 'Accounts'}{claim.paid_at ? ` · ${when(claim.paid_at)}` : ''}</>
            : <>{claim.payers?.length ? <People people={claim.payers} joiner=", " /> : 'Accounts team'} marks it paid after transfer</>,
    });
    return <Timeline nodes={nodes} />;
}

export function routeSourceText(route: RoutePreview) {
    if (route.source === 'property' && route.property) return <>Your claims follow the approval steps set for <strong>{route.property.name}</strong>. Each person is notified when it reaches them.</>;
    if (route.source === 'default') return <>Your claims follow your organization&apos;s default approval steps. Each person is notified when it reaches them.</>;
    return <>Your organization has not set up approval steps yet, so claims go to your reporting manager.</>;
}

/** Approve / reject the step that waits on this user, or mark an approved claim paid. */
export function DecisionPanel({ claim, busy, onDecide }: {
    claim: ListedClaim; busy: boolean;
    onDecide: (claim: ListedClaim, action: 'approve' | 'reject' | 'mark_paid', reason?: string) => void;
}) {
    const [rejecting, setRejecting] = useState(false);
    const [reason, setReason] = useState('');
    const steps = claim.approval_steps ?? [];
    const current = claim.current_step ?? 0;
    const next = steps[current + 1];
    if (claim.can_pay) return <section aria-label="Payment" className="space-y-3 rounded-[12px] border-2 border-primary bg-surface p-5 shadow-[0_1px_2px_rgb(16_24_40/4%)]">
        <h2 className="text-base font-extrabold text-text-primary">Payment</h2>
        <p className="text-[13px] text-text-secondary">Every approval step is done. Transfer <strong className="text-text-primary">{inr(claimTotal(claim))}</strong> to {claim.requester?.full_name || 'the employee'}, then mark it paid. They will be notified.</p>
        <Button type="button" className="h-11 w-full" disabled={busy} onClick={() => onDecide(claim, 'mark_paid')}><Banknote className="mr-1.5 size-4" /> Mark paid</Button>
    </section>;
    if (!claim.my_turn) return null;
    const waitingForEvidence = claim.expense_evidence_requests?.some(item => !item.response);
    return <section aria-label="Your decision" className="space-y-3 rounded-[12px] border-2 border-primary bg-surface p-5 shadow-[0_1px_2px_rgb(16_24_40/4%)]">
        <h2 className="text-base font-extrabold text-text-primary">Your decision</h2>
        <p className="text-[13px] text-text-secondary">{waitingForEvidence ? 'Approval is available after the submitter uploads all requested documents.'
            : <>You are an approver for <strong className="text-text-primary">Step {current + 1} · {steps[current]?.name}</strong>. Approving sends it to <strong className="text-text-primary">{next ? next.name : 'payment'}</strong>.</>}</p>
        {rejecting ? <form className="space-y-2" onSubmit={event => { event.preventDefault(); if (reason.trim()) onDecide(claim, 'reject', reason.trim()); }}>
            <label className="grid gap-1.5 text-[13px] font-semibold text-text-primary">Reason for rejection
                <textarea rows={3} value={reason} maxLength={1000} required autoFocus disabled={busy} placeholder={`Tell ${claim.requester?.full_name?.split(' ')[0] || 'the employee'} what to fix`}
                    onChange={event => setReason(event.target.value)}
                    className="w-full resize-y rounded-[var(--radius-sm)] border border-border bg-surface px-3 py-2 text-sm font-normal text-text-primary focus:outline-none focus:ring-2 focus:ring-primary" />
            </label>
            <div className="flex gap-2">
                <Button type="button" variant="solid" className="h-11 flex-1" disabled={busy} onClick={() => { setRejecting(false); setReason(''); }}>Cancel</Button>
                <Button type="submit" variant="danger" className="h-11 flex-1" disabled={busy || !reason.trim()}>Reject claim</Button>
            </div>
        </form> : <div className="flex gap-2">
            <Button type="button" variant="solid" className="h-11 flex-1 text-rose-700 hover:border-rose-400 dark:text-rose-300" disabled={busy} onClick={() => setRejecting(true)}>Reject</Button>
            <Button type="button" variant="success" className="h-11 flex-[2]" disabled={busy || waitingForEvidence} onClick={() => onDecide(claim, 'approve')}><Check className="mr-1.5 size-4" /> Approve</Button>
        </div>}
    </section>;
}
