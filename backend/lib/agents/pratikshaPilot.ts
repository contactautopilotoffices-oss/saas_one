import { reviewTicket, type TicketReviewInput } from './pratikshaTickets';

export const SS_PLAZA_PILOT = {
    organizationId: '211e1330-ad83-446d-941f-dcea48396798',
    propertyId: '79ba1aa5-bf91-4956-9dbe-ce9986790b53',
    doorTicket: 'AP-SSP-1760',
    materialTicket: 'AP-SSP-1413',
    mailbox: 'purchase@worksquare.in',
};

export const PILOT_MAIL_INTERVAL = 15 * 60_000;

type MailReport = 'Visit reported arranged' | 'Delivery reported' | 'Work reported complete' | 'Matched correspondence';

export interface PilotEvidence {
    messageId: string;
    matchedReference: string;
    receivedAt: string;
    subject: string;
    excerpt: string | null;
    report: MailReport;
}

export interface PilotDraft {
    recipient: string;
    text: string;
}

export interface PilotMailResult {
    status: 'checked' | 'unavailable';
    reason?: 'connection_missing' | 'read_failed';
    checkedAt: string;
    evidence: PilotEvidence[];
}

export interface PilotHandoff {
    key: string;
    kind: 'vendor' | 'material';
    reference: string;
    openedAt: string;
    question: string;
    owner: string;
    mail: PilotMailResult | null;
    draft: PilotDraft | null;
    nextCheckAt: string;
}

export interface PilotReview {
    ticketId: string;
    ticketNumber: string;
    title: string;
    status: string;
    sla: string;
    deadline: string | null;
    reason: string;
    checkedAt: string;
    nextCheckAt: string | null;
    siteDraft: PilotDraft | null;
    slaDraft: PilotDraft | null;
    handoffs: PilotHandoff[];
}

export type PilotTicket = Omit<TicketReviewInput, 'material_requests'> & {
    vendor_tagged_at: string | null;
    material_requests: (TicketReviewInput['material_requests'][number] & { created_at: string })[];
};

export function hasExactReference(text: string, reference: string) {
    if (!/^[a-z0-9][a-z0-9-]{3,63}$/i.test(reference)) return false;
    return new RegExp(`(?:^|[^a-z0-9-])${reference}(?:$|[^a-z0-9-])`, 'i').test(text);
}

export function mailEvidence(message: { messageId: string; receivedAt: string; subject: string; text: string }, reference: string, kind: PilotHandoff['kind']): PilotEvidence | null {
    if (!hasExactReference(`${message.subject}\n${message.text}`, reference)) return null;
    const sentences = message.text.split(/(?:[.!?](?:\s|$)|\r?\n)+/).map(value => value.trim()).filter(Boolean);
    // shortcut: conservative phrase match, use a verified extractor when supporting varied languages or implicit updates.
    const verifiedCandidate = sentences.find(line => !/\b(?:not|never|pending|expected|please|will|would|could|if|yet|awaiting|subject to)\b/i.test(line) && (
        kind === 'material' ? /\b(?:materials? (?:was|were|has been|have been) delivered|we (?:have )?delivered)\b/i.test(line)
            : /\b(?:vendor visit (?:is |has been )?confirmed|visit (?:is |has been )?booked|(?:repair|work) (?:is |has been )?completed|we (?:have )?completed the (?:repair|work))\b/i.test(line)
    ));
    const report: MailReport = !verifiedCandidate ? 'Matched correspondence' : kind === 'material' ? 'Delivery reported'
        : /completed/i.test(verifiedCandidate) ? 'Work reported complete' : 'Visit reported arranged';
    return {
        messageId: message.messageId, matchedReference: reference, receivedAt: message.receivedAt, subject: message.subject.slice(0, 180),
        excerpt: (verifiedCandidate ?? sentences.find(line => hasExactReference(line, reference)))?.slice(0, 250) ?? null,
        report,
    };
}

export function buildPilotReview(ticket: PilotTicket, names: ReadonlyMap<string, string>, at: string, previous?: PilotReview): PilotReview {
    const now = Date.parse(at);
    const triage = reviewTicket(ticket, names, now);
    const ticketNumber = ticket.ticket_number ?? '';
    const active = !['resolved', 'closed', 'completed'].includes(ticket.status);
    const handoffs: PilotHandoff[] = [];

    function handoff(kind: PilotHandoff['kind'], key: string, reference: string, openedAt: string, userId: string | null, question: string) {
        const prior = previous?.handoffs.find(item => item.key === key && item.openedAt === openedAt);
        const owner = (userId && names.get(userId)) || 'Owner needed';
        const nextCheckAt = prior?.nextCheckAt ?? at;
        handoffs.push({ key, kind, reference, openedAt, owner, question, nextCheckAt, mail: prior?.mail ?? null, draft: null });
    }

    // Both dependencies are watched independently so clearing one preserves the other.
    if (active && ticket.needs_vendor_procurement && ticket.vendor_procurement_status !== 'vendor_arranged') {
        handoff('vendor', 'vendor', ticketNumber, ticket.vendor_tagged_at ?? ticket.created_at, ticket.assigned_procurement_user_id,
            'Has the vendor visit been confirmed, or is the work reported complete? Find the purchase-mail evidence.');
    }
    if (active) {
        for (const material of ticket.material_requests) {
            if (['delivered', 'rejected', 'cancelled'].includes(material.status ?? '')) continue;
            handoff('material', `material:${material.id}`, material.id, material.created_at, material.assignee_uid,
                `Is there a quotation, order, delivery ETA, or delivery confirmation for this material request? FMS status is ${material.status?.replaceAll('_', ' ') || 'unverified'}.`);
        }
    }

    const siteOwner = ticket.assigned_to ? names.get(ticket.assigned_to) : null;
    const siteDraft = active && ticketNumber === SS_PLAZA_PILOT.doorTicket && ticket.status !== 'pending_validation' && siteOwner ? {
        recipient: siteOwner,
        text: `Hi ${siteOwner}, could you confirm whether the TPS Process entrance door at SS Plaza is safe to keep in use? The ticket reports that it closes very fast and loudly. Please record any temporary precautions in ${ticketNumber} while the vendor is arranged.`,
    } : null;
    const slaDraft = active && siteOwner && (triage.sla.label === 'Recorded deadline at risk' || triage.sla.label === 'Past recorded deadline') ? {
        recipient: siteOwner,
        text: `Hi ${siteOwner}, ${ticketNumber} is ${triage.sla.label === 'Past recorded deadline' ? 'past' : 'approaching'} its recorded SLA deadline. Please record the current blocker and the expected completion time in FMS.`,
    } : null;
    return {
        ticketId: ticket.id, ticketNumber, title: ticket.title, status: ticket.status,
        sla: active ? triage.sla.label : 'Ticket complete', deadline: ticket.sla_deadline,
        reason: ticket.status === 'pending_validation' && handoffs.length ? 'Tenant validation is pending and a procurement dependency is still open.'
            : active ? triage.reason : 'The FMS ticket is complete.', checkedAt: at,
        nextCheckAt: active ? triage.followUpAt : null, siteDraft, slaDraft, handoffs,
    };
}

export function completePilotReview(review: PilotReview): PilotReview {
    const handoffs = review.handoffs.map(handoff => {
        const report = handoff.mail?.status === 'checked' && handoff.mail.evidence[0]?.matchedReference === handoff.reference
            ? handoff.mail.evidence[0].report : undefined;
        const request = handoff.kind === 'material' ? `material request ${handoff.reference} on ${review.ticketNumber}` : `vendor request on ${review.ticketNumber}`;
        const ask = report === 'Delivery reported' ? `Purchase mail reports delivery. Please verify receipt and update the linked ${request} to Delivered in FMS if it is confirmed.`
            : report === 'Visit reported arranged' ? `Purchase mail reports a confirmed visit. Please verify the visit details and mark the ${request} as Vendor Arranged in FMS if confirmed.`
                : report === 'Work reported complete' ? `Purchase mail reports completion. Please verify the vendor details for the ${request} and share the completion evidence for the site check.`
                    : handoff.kind === 'material' ? `Please share the current status and next confirmed milestone for the ${request}. If the ETA is pending, when can we check again?`
                        : `Please confirm the earliest vendor visit date and time for the ${request}. If the ETA is pending, when can we check again?`;
        return { ...handoff, draft: handoff.owner === 'Owner needed' ? null : { recipient: handoff.owner, text: `Hi ${handoff.owner}, ${ask}` } };
    });
    const nextCheckAt = [review.nextCheckAt, ...handoffs.map(item => item.nextCheckAt)].filter((value): value is string => Boolean(value)).sort()[0] ?? null;
    return { ...review, handoffs, nextCheckAt };
}
