import { stripQuotedText } from '@/backend/lib/ira/procurement/reply';
import { grantForMailbox } from '@/backend/lib/mail/accounts';
import { supabaseAdmin as db } from '@/backend/lib/supabase/admin';
import { grantOwning, mailboxAddress, ZohoMailService, type MailSource } from '@/backend/services/zohoMailService';
import type { AgentRuntimeConfig } from '@/frontend/types/agentRuntime';
import {
    buildPilotReview, completePilotReview, mailEvidence, PILOT_MAIL_INTERVAL, SS_PLAZA_PILOT,
    type PilotEvidence, type PilotHandoff, type PilotReview, type PilotTicket,
} from './pratikshaPilot';

const pilot = SS_PLAZA_PILOT;

async function purchaseSource(): Promise<MailSource | null> {
    const { data: ira, error } = await db.from('oem_agents').select('runtime,status')
        .eq('organization_id', pilot.organizationId).eq('agent_key', 'ira').maybeSingle();
    if (error) throw error;
    if (!ira || ['paused', 'retired'].includes(ira.status)) return null;
    const connected = await grantForMailbox(pilot.organizationId, pilot.mailbox);
    if (connected) return { grant: { refreshToken: connected.refreshToken, dc: connected.dc } };

    const inbox = (ira.runtime as AgentRuntimeConfig | null)?.inbox;
    const addresses = [inbox?.poll_address, ...(inbox?.poll_addresses ?? [])].filter(Boolean).map(address => address?.trim().toLowerCase());
    const pinned = process.env.ZOHO_MAIL_ORG_ID === pilot.organizationId;
    if (!addresses.includes(pilot.mailbox) && (addresses.length || !pinned || mailboxAddress().toLowerCase() !== pilot.mailbox)) return null;

    const prefix = pinned ? await grantOwning(pilot.mailbox) : null;
    return prefix ? { prefix } : null;
}

async function searchPurchaseMail(source: MailSource, reference: string, kind: PilotHandoff['kind']): Promise<PilotEvidence[]> {
    // shortcut: one bounded page of exact-reference matches, paginate if a case outgrows the pilot search.
    const messages = await ZohoMailService.searchReference(source, pilot.mailbox, reference);
    const newest = messages.sort((left, right) => Date.parse(right.sentAt) - Date.parse(left.sentAt)).slice(0, 4);
    const evidence = await Promise.all(newest.map(async message => {
        const { content } = await ZohoMailService.getMessageContentFrom(source, message.messageId, message.folderId, pilot.mailbox);
        const text = stripQuotedText(content
            .replace(/<blockquote\b[^>]*>[\s\S]*?<\/blockquote>/gi, '')
            .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
            .replace(/<\/?(?:div|p|br|tr)\b[^>]*>/gi, '\n')
            .replace(/<[^>]+>/g, ' ').replace(/&(?:nbsp|#160);/gi, ' '));
        return mailEvidence({ messageId: message.messageId, receivedAt: message.sentAt, subject: message.subject, text }, reference, kind);
    }));
    return evidence.filter((item): item is PilotEvidence => item !== null);
}

export async function runPratikshaPilot({ preview = false, now = new Date() } = {}): Promise<PilotReview[]> {
    const at = now.toISOString();
    const property = await db.from('properties').select('id').eq('id', pilot.propertyId)
        .eq('organization_id', pilot.organizationId).eq('name', 'SS Plaza').eq('is_active', true).maybeSingle();
    if (property.error) throw property.error;
    if (!property.data) throw new Error('SS Plaza pilot property was not verified.');

    const tickets = await db.from('tickets').select(`
        id,ticket_number,title,status,internal,priority,created_at,raised_by,assigned_to,
        sla_hours,sla_started,sla_deadline,sla_paused,sla_pause_reason,sla_breached,
        work_paused,work_pause_reason,needs_vendor_procurement,vendor_procurement_status,
        vendor_procurement_note,vendor_tagged_at,vendor_tagged_by,assigned_procurement_user_id,
        material_requests(id,status,assignee_uid,requested_by,items,created_at)
    `).eq('property_id', pilot.propertyId).or(`organization_id.eq.${pilot.organizationId},organization_id.is.null`)
        .in('ticket_number', [pilot.doorTicket, pilot.materialTicket]);
    if (tickets.error) throw tickets.error;
    if (tickets.data.length !== 2 || new Set(tickets.data.map(ticket => ticket.ticket_number)).size !== 2) {
        throw new Error('Expected two unique SS Plaza pilot tickets.');
    }
    const rows = tickets.data.map(ticket => ({ ...ticket, ticket_comments: [], ticket_activity_log: [] })) as unknown as PilotTicket[];
    const owners = [...new Set(rows.flatMap(row => [row.assigned_to, row.assigned_procurement_user_id, row.vendor_tagged_by,
        ...row.material_requests.flatMap(request => [request.assignee_uid, request.requested_by])]).filter((id): id is string => Boolean(id)))];
    const [people, saved] = await Promise.all([
        owners.length ? db.from('users').select('id,full_name').in('id', owners) : null,
        preview ? null : db.from('pratiksha_ticket_reviews').select('ticket_id,review')
            .eq('organization_id', pilot.organizationId).eq('property_id', pilot.propertyId).in('ticket_id', rows.map(row => row.id)),
    ]);
    if (people?.error) throw people.error;
    if (saved?.error) throw saved.error;
    const names = new Map((people?.data ?? []).flatMap(person => person.full_name ? [[person.id, person.full_name] as const] : []));
    const previous = new Map((saved?.data ?? []).map(row => [row.ticket_id, row.review as PilotReview]));
    const reviews = rows.map(row => buildPilotReview(row, names, at, previous.get(row.id)));
    const due = reviews.flatMap(review => review.handoffs.filter(handoff => handoff.nextCheckAt <= at)
        .map(handoff => ({ handoff, ticketNumber: review.ticketNumber })));

    let source: MailSource | null = null;
    let sourceFailed = false;
    if (due.length) {
        try { source = await purchaseSource(); }
        catch { sourceFailed = true; }
    }
    const searches = new Map<string, Promise<PilotEvidence[]>>();
    const search = (mailSource: MailSource, reference: string, kind: PilotHandoff['kind']) => {
        const key = `${kind}:${reference}`;
        const existing = searches.get(key);
        if (existing) return existing;
        const job = searchPurchaseMail(mailSource, reference, kind);
        searches.set(key, job);
        return job;
    };
    await Promise.all(due.map(async ({ handoff, ticketNumber }) => {
        try {
            if (!source) throw new Error('Mailbox unavailable');
            let evidence = (await search(source, handoff.reference, handoff.kind))
                .filter(item => Date.parse(item.receivedAt) >= Date.parse(handoff.openedAt));
            if (!evidence.length && handoff.kind === 'material') {
                evidence = (await search(source, ticketNumber, handoff.kind))
                    .filter(item => Date.parse(item.receivedAt) >= Date.parse(handoff.openedAt))
                    .map(item => ({ ...item, report: 'Matched correspondence' }));
            }
            handoff.mail = { status: 'checked', checkedAt: at, evidence };
        } catch {
            handoff.mail = { status: 'unavailable', reason: source || sourceFailed ? 'read_failed' : 'connection_missing', checkedAt: at, evidence: handoff.mail?.evidence ?? [] };
        }
        handoff.nextCheckAt = new Date(now.getTime() + PILOT_MAIL_INTERVAL).toISOString();
    }));
    const results = reviews.map(completePilotReview);
    if (preview) return results;

    for (const review of results) {
        const record = { ticket_id: review.ticketId, organization_id: pilot.organizationId, property_id: pilot.propertyId, checked_at: at, review };
        const inserted = await db.from('pratiksha_ticket_reviews').upsert(record, { onConflict: 'ticket_id', ignoreDuplicates: true });
        if (inserted.error) throw inserted.error;
        // A delayed invocation cannot overwrite a more recent observation.
        const updated = await db.from('pratiksha_ticket_reviews').update({ checked_at: at, review })
            .eq('ticket_id', review.ticketId).eq('organization_id', pilot.organizationId).eq('property_id', pilot.propertyId).lt('checked_at', at);
        if (updated.error) throw updated.error;
    }
    return results;
}
