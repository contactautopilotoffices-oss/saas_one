import { LifecycleError, transitionCase, type ApprovalProposal, type CaseAction, type LifecycleApproval, type LifecycleCase } from './lifecycle';

export function needsLifecycleApproval(record: LifecycleCase, command: CaseAction): command is ApprovalProposal {
    switch (command.action) {
        case 'verification': return command.outcome === 'approved' || (record.kind === 'onboarding' &&
            ['discrepancy', 'unable to verify'].includes(record.data.verification ?? '') && command.outcome === 'clear');
        case 'reschedule':
        case 'probation':
        case 'withdraw_exit': return true;
        case 'notice': return command.decision !== 'Served';
        case 'reopen_case': return record.kind === 'offboarding';
        case 'last_day': return record.kind === 'offboarding' && !!record.data.lastDay;
        default: return false;
    }
}

export function proposeLifecycleApproval(record: LifecycleCase, proposal: ApprovalProposal, actorId: string,
    candidates: { hod?: string | null; hrHeads: readonly (string | null)[]; directors: readonly (string | null)[] }, today: string) {
    if (record.data.approval?.status === 'pending') throw new LifecycleError('Resolve the existing approval request first.');
    transitionCase(record, proposal, true, today);
    const used = new Set([actorId]);
    const steps: LifecycleApproval['steps'] = [];
    function assign(level: LifecycleApproval['steps'][number]['level'], options: readonly (string | null | undefined)[]) {
        const userId = options.find((candidate): candidate is string => !!candidate && !used.has(candidate));
        if (!userId) throw new LifecycleError(`Assign a separate active ${level} approver in HR configuration first.`);
        used.add(userId);
        steps.push({ level, userId });
    }
    if (proposal.action === 'reopen_case') assign('Director', candidates.directors);
    else {
        assign('Department head', [candidates.hod]);
        assign('HR Head', candidates.hrHeads);
    }
    if (proposal.action === 'notice' && proposal.decision === 'Waived' && proposal.days > 15) assign('Director', candidates.directors);
    return { ...record.data, approval: { status: 'pending', requestor: actorId, proposal, steps, completed: 0, requestVersion: record.version + 1,
        currentApproverId: steps[0].userId } satisfies LifecycleApproval };
}

export function reviewLifecycleApproval(record: LifecycleCase, command: Extract<CaseAction, { action: 'review_approval' }>, actor: string, today: string) {
    const current = record.data.approval;
    if (!current || current.status !== 'pending' || current.currentApproverId !== actor || current.requestor === actor) {
        throw new LifecycleError('This decision is assigned to another approver.', 403);
    }
    const level = current.steps[current.completed].level;
    const detail = `${level} ${command.decision === 'approve' ? 'approved' : 'declined'} · ${command.reason}`;
    const completed = current.completed + 1;
    const approval: LifecycleApproval = command.decision === 'decline' ? { ...current, status: 'declined', currentApproverId: undefined } :
        { ...current, completed, currentApproverId: current.steps[completed]?.userId,
            status: current.steps[completed] ? 'pending' : 'approved' };
    if (approval.status !== 'approved') return { stage: record.stage, data: { ...record.data, approval }, detail, employee: null, action: 'review_approval' };
    const next = transitionCase(record, current.proposal, true, today);
    return { ...next, action: current.proposal.action, data: { ...next.data, approval },
        detail: `${detail}${next.detail ? ` · ${next.detail}` : ''}` };
}
