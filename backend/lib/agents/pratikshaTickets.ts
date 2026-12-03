export const REVIEW_WINDOW_MINUTES = 30;

export interface TicketReviewInput {
    id: string;
    ticket_number: string | null;
    title: string;
    status: string;
    internal: boolean | null;
    priority: string | null;
    created_at: string;
    raised_by: string | null;
    assigned_to: string | null;
    sla_hours: number | null;
    sla_started: boolean | null;
    sla_deadline: string | null;
    sla_paused: boolean | null;
    sla_pause_reason: string | null;
    sla_breached: boolean | null;
    work_paused: boolean | null;
    work_pause_reason: string | null;
    needs_vendor_procurement: boolean | null;
    vendor_procurement_status: string | null;
    vendor_procurement_note: string | null;
    vendor_tagged_by?: string | null;
    assigned_procurement_user_id: string | null;
    material_requests: { id: string; status: string | null; assignee_uid: string | null; requested_by?: string | null; items?: unknown }[];
    ticket_comments: { id: string; comment: string; created_at: string; is_internal: boolean | null }[];
    ticket_activity_log: { id: string; action: string; new_value: string | null; created_at: string }[];
}

const CLEARED_MATERIAL_STATES = new Set(['delivered', 'rejected', 'cancelled']);

function materialNames(items: unknown) {
    if (!Array.isArray(items)) return '';
    return items.flatMap(item => item && typeof item === 'object' && 'name' in item && typeof item.name === 'string'
        ? [item.name.trim().slice(0, 80)] : []).filter(Boolean).slice(0, 3).join(', ');
}

function recordedSla(ticket: TicketReviewInput, now: number) {
    const deadline = Date.parse(ticket.sla_deadline ?? '');
    const reviewAt = deadline - REVIEW_WINDOW_MINUTES * 60_000;
    if (ticket.status === 'pending_validation') return { label: 'Awaiting validation', tone: 'neutral' } as const;
    if (ticket.sla_paused) return { label: 'Clock paused', tone: 'neutral' } as const;
    if (ticket.internal !== false) return { label: 'SLA applicability unverified', tone: 'warning' } as const;
    if (!Number.isFinite(deadline)) {
        return { label: ticket.sla_started || ticket.sla_deadline ? 'Deadline missing or invalid' : 'No running deadline recorded', tone: 'warning' } as const;
    }
    if (ticket.sla_started !== true || (ticket.sla_breached && deadline > now)) {
        return { label: 'SLA record needs review', tone: 'warning' } as const;
    }
    if (deadline <= now) return { label: 'Past recorded deadline', tone: 'danger' } as const;
    if (reviewAt <= now) return { label: 'Recorded deadline at risk', tone: 'warning' } as const;
    return { label: 'Within recorded deadline', tone: 'normal', reviewAt: new Date(reviewAt).toISOString() } as const;
}

export function reviewTicket(ticket: TicketReviewInput, names: ReadonlyMap<string, string>, now: number, eligibleRequester?: string) {
    const assignee = ticket.assigned_to ? names.get(ticket.assigned_to) ?? 'Assigned staff member' : 'Unassigned';
    const waitingMaterials = ticket.material_requests.filter(request => !CLEARED_MATERIAL_STATES.has(request.status ?? ''));
    const waitingVendor = ticket.needs_vendor_procurement && ticket.vendor_procurement_status !== 'vendor_arranged';
    const sla = recordedSla(ticket, now);
    const blockers: { label: string; owner: string; reportedBy?: string; source: string }[] = waitingMaterials.map(request => ({
        label: `Material request ${request.id.slice(0, 8)} · ${(request.status || 'status missing').replaceAll('_', ' ')}${materialNames(request.items) ? ` · ${materialNames(request.items)}` : ''}`,
        owner: request.assignee_uid ? names.get(request.assignee_uid) ?? 'Assigned procurement contact' : 'Procurement owner unverified',
        reportedBy: request.requested_by ? `Requested by ${names.get(request.requested_by) ?? 'user unverified'}` : 'Requester not recorded',
        source: `material_request:${request.id}`,
    }));
    if (waitingVendor) blockers.unshift({
        label: `Vendor arrangement · ${(ticket.vendor_procurement_status || 'status missing').replaceAll('_', ' ')}`,
        owner: (ticket.assigned_procurement_user_id && names.get(ticket.assigned_procurement_user_id)) || 'Procurement owner unverified',
        reportedBy: ticket.vendor_tagged_by ? `Vendor need tagged or updated by ${names.get(ticket.vendor_tagged_by) ?? 'user unverified'}` : 'Vendor tagger not recorded',
        source: `ticket:${ticket.id}`,
    });
    if (ticket.work_paused) blockers.push({ label: ticket.work_pause_reason || 'Work paused · reason missing', owner: assignee, source: `ticket:${ticket.id}` });

    let reason = 'Work is still open. No current blocker is recorded.';
    let owner = assignee;
    let followUp = 'Ask the assignee for progress and a completion estimate.';
    let followUpAt: string | null = null;
    if (ticket.status === 'pending_validation') {
        reason = 'Work was marked complete and tenant validation is pending.';
        owner = eligibleRequester || 'Eligible tenant · verify recipient';
        followUp = 'Check for tenant approval or rejection.';
    } else if (blockers.length) {
        reason = `Open blocker: ${blockers.map(blocker => `${blocker.label}. ${blocker.reportedBy ? `${blocker.reportedBy}. ` : ''}Responsible: ${blocker.owner}.`).join(' ')}`;
        if (waitingVendor && ticket.vendor_procurement_note?.trim()) reason += ` Vendor note: ${ticket.vendor_procurement_note.trim().slice(0, 180)}.`;
        if (ticket.sla_paused) reason += ` SLA paused: ${ticket.sla_pause_reason?.trim().slice(0, 180) || 'reason not recorded'}.`;
        owner = [...new Set(blockers.map(blocker => blocker.owner))].join(', ');
        followUp = waitingVendor && waitingMaterials.length
            ? 'Ask the vendor owner for visit ETA and the material owner for delivery ETA; record both updates on the ticket.'
            : waitingVendor ? `Ask ${blockers[0].owner} whether the vendor is confirmed and when the visit is expected; update the ticket.`
                : waitingMaterials.length ? `Ask ${owner} for material status and delivery ETA; update the ticket.`
                    : `Ask ${assignee} what is needed to resume work.`;
    } else if (ticket.sla_paused) {
        reason = 'The SLA is paused and no active vendor or material dependency is recorded.';
        followUp = ticket.assigned_to ? 'Check the pause reason with the ticket owner.' : 'Verify the property escalation contact and ask who owns the pause.';
    } else if (!ticket.assigned_to) {
        reason = 'No assignee is recorded.';
        followUp = 'Verify the property escalation contact and request assignment.';
    } else if (ticket.status === 'assigned') {
        reason = 'Assigned and awaiting recorded work start.';
        followUp = 'Ask the assignee when work will start.';
    } else if (ticket.status === 'blocked' || ticket.status === 'paused') {
        reason = `Marked ${ticket.status}. The reason is unverified.`;
        followUp = 'Ask the assignee what is blocking work and who can clear it.';
    }

    if (sla.reviewAt && ticket.assigned_to && !blockers.length) {
        followUpAt = sla.reviewAt;
    } else if (sla.label === 'Past recorded deadline' || sla.label === 'Recorded deadline at risk') {
        followUpAt = new Date(now).toISOString();
    }
    if (sla.label === 'Deadline missing or invalid' || sla.label === 'SLA record needs review'
        || (sla.label === 'No running deadline recorded' && ticket.assigned_to)) {
        followUp += ' Verify the SLA record before an SLA escalation.';
    }

    return {
        id: ticket.id, number: ticket.ticket_number, title: ticket.title, status: ticket.status,
        priority: ticket.priority, createdAt: ticket.created_at, internal: ticket.internal,
        deadline: ticket.sla_deadline, hours: ticket.sla_hours, pauseReason: ticket.sla_pause_reason,
        breachRecorded: ticket.sla_breached, sla, reason, owner, assignee, followUp, followUpAt, blockers,
        vendorNote: waitingVendor ? ticket.vendor_procurement_note : null,
        comments: ticket.ticket_comments, activity: ticket.ticket_activity_log,
    };
}

export type PratikshaTicketReview = ReturnType<typeof reviewTicket>;

export function assessmentNote(review: PratikshaTicketReview, decision: { error?: string }) {
    const latestComment = review.comments[0];
    const body = [review.reason, !review.blockers.length ? `Responsible: ${review.owner}.` : null, `SLA: ${review.sla.label}.`,
        latestComment ? `Latest ticket comment: ${latestComment.comment.slice(0, 240)}` : null,
        `Next: ${review.followUp}`,
        decision.error ? `AI decision unavailable: ${decision.error}` : null,
    ].filter(Boolean).join(' ');
    const sources = new Set([`ticket:${review.id}`, ...review.blockers.map(blocker => blocker.source),
        ...(latestComment ? [`comment:${latestComment.id}`] : [])]);
    return { body, evidence: [...sources].map(source => ({ source })) };
}
