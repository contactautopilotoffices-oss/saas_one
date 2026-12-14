import { APPROVAL_LEVEL_LABELS, type Requisition, type RequisitionApproval, type RequisitionLevel, type RequisitionAccess } from './types';

export function directorDecisionOverdue(status: unknown, level: unknown, enteredAt: string | null, now = new Date()) {
  return status === 'submitted' && level === 'director' && !!enteredAt && +now - Date.parse(enteredAt) >= 48 * 3_600_000;
}

export function hrDirectorFallback(request: Requisition, userId: string | undefined, access: Pick<RequisitionAccess, 'approverLevels'>, now = new Date()) {
  return !!userId && request.raisedBy !== userId && !(request.approvalRoute && request.currentApproverId === userId)
    && !access.approverLevels.includes('director') && access.approverLevels.includes('hr_head')
    && directorDecisionOverdue(request.status, request.currentLevel, request.levelEnteredAt, now);
}

export function requisitionProgress(request: Requisition, approvals: RequisitionApproval[]) {
  const history = approvals.filter(a => !request.submittedAt || Date.parse(a.at) >= Date.parse(request.submittedAt));
  const steps: { level: RequisitionLevel; name: string }[] = request.approvalRoute?.steps?.slice() ?? [];
  for (const level of ['hod', 'hr_head', 'director'] as const) {
    if (steps.some(s => s.level === level)) continue;
    const past = history.find(a => a.level === level && a.action !== 'submitted');
    const planned = request.legacyUpcoming?.find(s => s.level === level);
    if (past || planned || request.currentLevel === level || (request.approvalRoute && level === 'director')) {
      steps.push({ level, name: past?.byName || planned?.name || APPROVAL_LEVEL_LABELS[level] });
    }
  }
  const labels = { approved: 'Approved', rejected: 'Rejected', sent_back: 'Sent back', escalated: 'Escalated' } as const;
  return steps.map(step => {
    const current = request.currentLevel === step.level;
    const decision = history.find(a => a.level === step.level && a.action in labels);
    let status = 'Upcoming';
    if (current) status = request.status === 'on_hold' ? 'On hold' : 'Awaiting approval';
    else if (decision) status = labels[decision.action as keyof typeof labels];
    else if (['rejected', 'withdrawn', 'sent_back'].includes(request.status)) status = 'Stopped';
    else if (request.status === 'approved') status = 'Not required';
    else if (step.level === 'director') status = 'Only if required';
    const name = (current ? request.currentApproverName : decision?.byName) || step.name;
    return { level: step.level, name, current, status };
  });
}
