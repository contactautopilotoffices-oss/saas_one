import { grantForMailbox } from '@/backend/lib/mail/accounts';
import { stripQuotedText } from '@/backend/lib/ira/procurement/reply';
import { supabaseAdmin as db } from '@/backend/lib/supabase/admin';
import { ZohoMailService } from '@/backend/services/zohoMailService';
import { NotificationService } from '@/backend/services/NotificationService';
import { finishRun, startRun } from './runtime';
import { mailEvidence } from './pratikshaPilot';
import { decidePratiksha, nextPratikshaCheck, pratikshaFingerprint } from './pratikshaAgent';
import { assessmentNote, reviewTicket, type TicketReviewInput } from './pratikshaTickets';

type Config = { property_id: string; organization_id: string; mode: 'off' | 'review' | 'live'; push_enabled: boolean; follow_up_minutes: number; stale_hours: number; max_push_per_ticket: number; updated_at: string };
type Due = { ticket_id: string; organization_id: string; property_id: string };
type Ticket = TicketReviewInput & { property_id: string; organization_id: string; category_id: string | null; updated_at: string; description: string | null; resolution_notes: string | null };

const fields = `id,ticket_number,title,description,status,internal,priority,created_at,updated_at,property_id,organization_id,category_id,resolution_notes,raised_by,assigned_to,
    sla_hours,sla_started,sla_deadline,sla_paused,sla_pause_reason,sla_breached,work_paused,work_pause_reason,
    needs_vendor_procurement,vendor_procurement_status,vendor_procurement_note,vendor_tagged_by,assigned_procurement_user_id,
    material_requests(id,status,assignee_uid,requested_by,items),ticket_comments(id,comment,created_at,is_internal),ticket_activity_log(id,action,new_value,created_at)`;

async function note(row: Due, eventKey: string, agentKey: 'pratiksha' | 'ira', kind: string, body: string, evidence: unknown[] = []) {
    const saved = await db.from('pratiksha_ticket_notes').upsert({ organization_id: row.organization_id, property_id: row.property_id,
        ticket_id: row.ticket_id, event_key: eventKey, agent_key: agentKey, kind, body, evidence }, { onConflict: 'organization_id,event_key', ignoreDuplicates: true });
    if (saved.error) throw saved.error;
}

async function iraMail(row: Due, reference: string, kind: 'vendor' | 'material', eventKey: string): Promise<string[]> {
    const { data: ira, error } = await db.from('oem_agents').select('runtime,status').eq('organization_id', row.organization_id).eq('agent_key', 'ira').maybeSingle();
    if (error) throw error;
    const inbox = ira?.runtime as { inbox?: { poll_address?: string; poll_addresses?: string[] } } | null;
    const address = inbox?.inbox?.poll_address || inbox?.inbox?.poll_addresses?.[0];
    if (!ira || ['paused', 'retired'].includes(ira.status) || !address) {
        await note(row, `ira:${eventKey}`, 'ira', 'handoff', 'Ira could not check purchase mail because an active mailbox is not configured.');
        return [];
    }
    const grant = await grantForMailbox(row.organization_id, address);
    if (!grant) {
        await note(row, `ira:${eventKey}`, 'ira', 'handoff', 'Ira could not check purchase mail because the mailbox connection is unavailable.');
        return [];
    }
    try {
        const source = { grant: { refreshToken: grant.refreshToken, dc: grant.dc } };
        const messages = (await ZohoMailService.searchReference(source, address, reference)).slice(0, 3);
        const evidence = (await Promise.all(messages.map(async message => {
            const { content } = await ZohoMailService.getMessageContentFrom(source, message.messageId, message.folderId, address);
            const plain = stripQuotedText(content.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/gi, ' '));
            return mailEvidence({ messageId: message.messageId, receivedAt: message.sentAt, subject: message.subject, text: plain }, reference, kind);
        }))).filter(item => item !== null);
        const reports = [...new Set(evidence.map(item => item.report))];
        await note(row, `ira:${eventKey}:${pratikshaFingerprint(evidence.map(item => item.messageId))}`, 'ira', 'handoff', evidence.length
            ? `Ira found ${evidence.length} exact-reference purchase-mail ${evidence.length === 1 ? 'message' : 'messages'} for ${reference}. ${reports.join(', ')}. Verify the current FMS state before treating a reported milestone as complete.`
            : `Ira found no exact-reference purchase-mail message for ${reference}.`,
        evidence.map(item => ({ source: 'zoho_mail', messageId: item.messageId, receivedAt: item.receivedAt, report: item.report })));
        return reports;
    } catch {
        await note(row, `ira:${eventKey}`, 'ira', 'handoff', 'Ira could not complete this purchase-mail check. A later review is needed.');
        return [];
    }
}

async function verifiedRecipient(ticket: Ticket, hasDependency: boolean): Promise<string | null> {
    if (ticket.status === 'pending_validation') return null;
    const materialOwner = ticket.material_requests.find(request => !['delivered', 'rejected', 'cancelled'].includes(request.status ?? ''))?.assignee_uid;
    const id = hasDependency ? materialOwner || ticket.assigned_procurement_user_id || ticket.assigned_to : ticket.assigned_to;
    if (!id) return null;
    const [property, organization] = await Promise.all([
        db.from('property_memberships').select('user_id').eq('property_id', ticket.property_id).eq('user_id', id).eq('is_active', true).not('role', 'in', '(tenant,super_tenant)').limit(1),
        db.from('organization_memberships').select('user_id').eq('organization_id', ticket.organization_id).eq('user_id', id).eq('is_active', true).not('role', 'in', '(tenant,super_tenant)').limit(1),
    ]);
    if (property.error || organization.error) throw property.error || organization.error;
    return property.data?.length || organization.data?.length ? id : null;
}

export async function reviewPratikshaTicket(row: Due, now = new Date()) {
    const [configResult, agentResult, ticketResult, savedResult, pushesResult] = await Promise.all([
        db.from('pratiksha_property_config').select('*').eq('property_id', row.property_id).eq('organization_id', row.organization_id).maybeSingle(),
        db.from('oem_agents').select('status,model_config').eq('organization_id', row.organization_id).eq('agent_key', 'pratiksha').maybeSingle(),
        db.from('tickets').select(fields).eq('id', row.ticket_id).eq('property_id', row.property_id)
            .or(`organization_id.eq.${row.organization_id},organization_id.is.null`)
            .order('created_at', { referencedTable: 'ticket_comments', ascending: false }).limit(5, { referencedTable: 'ticket_comments' })
            .order('created_at', { referencedTable: 'ticket_activity_log', ascending: false }).limit(5, { referencedTable: 'ticket_activity_log' }).maybeSingle(),
        db.from('pratiksha_ticket_reviews').select('checked_at,review').eq('ticket_id', row.ticket_id).maybeSingle(),
        db.from('pratiksha_push_outbox').select('created_at,status').eq('organization_id', row.organization_id)
            .eq('property_id', row.property_id).eq('ticket_id', row.ticket_id).neq('status', 'cancelled')
            .order('created_at', { ascending: false }).limit(10),
    ]);
    const failure = configResult.error || agentResult.error || ticketResult.error || savedResult.error || pushesResult.error;
    if (failure) throw failure;
    const config = configResult.data as Config | null;
    const agent = agentResult.data;
    const ticket = ticketResult.data ? { ...(ticketResult.data as unknown as Ticket), organization_id: row.organization_id } : null;
    if (!config || config.mode === 'off' || !agent || !['shadow', 'live'].includes(agent.status) || !ticket
        || ['resolved', 'closed', 'completed'].includes(ticket.status)) return;
    const ownerIds = [...new Set([ticket.assigned_to, ticket.assigned_procurement_user_id, ticket.vendor_tagged_by, ticket.raised_by,
        ...ticket.material_requests.flatMap(request => [request.assignee_uid, request.requested_by])].filter((id): id is string => Boolean(id)))];
    const people = ownerIds.length ? await db.from('users').select('id,full_name').in('id', ownerIds) : null;
    if (people?.error) throw people.error;
    const names = new Map((people?.data ?? []).map(person => [person.id, person.full_name] as const));
    const review = reviewTicket(ticket, names, now.getTime());
    const sources = [
        { id: `ticket:${ticket.id}`, text: JSON.stringify({ status: ticket.status, slaDeadline: ticket.sla_deadline,
            slaPaused: ticket.sla_paused, workPaused: ticket.work_paused, vendorStatus: ticket.vendor_procurement_status,
            vendorNote: ticket.vendor_procurement_note, vendorTaggedBy: ticket.vendor_tagged_by,
            vendorOwner: ticket.assigned_procurement_user_id }) },
        ...ticket.material_requests.map(request => ({ id: `material_request:${request.id}`, text: JSON.stringify({
            status: request.status, items: request.items, requestedBy: request.requested_by, assignee: request.assignee_uid,
        }) })),
        ...ticket.ticket_comments.map(comment => ({ id: `comment:${comment.id}`, text: comment.comment.slice(0, 500) })),
        ...ticket.ticket_activity_log.map(event => ({ id: `activity:${event.id}`, text: `${event.action}: ${event.new_value ?? ''}`.slice(0, 300) })),
    ];
    const hasDependency = review.blockers.some(blocker => /Vendor|Material request/.test(blocker.label));
    const modelName = (agent.model_config as { model?: string } | null)?.model
        || await (await import('@/task-manager/ai/AiModelSettings')).chainFor('brain_turn').then(chain => chain[0] ?? null).catch(() => null);
    const priorPushes = pushesResult.data ?? [];
    const decision = await decidePratiksha({ ticket: { number: ticket.ticket_number ?? '', title: ticket.title, status: ticket.status,
        categoryId: ticket.category_id, openHours: Math.max(0, Math.floor((now.getTime() - Date.parse(ticket.created_at)) / 3_600_000)),
        longOpenAfterHours: config.stale_hours, priorPushes: priorPushes.length, lastPushAt: priorPushes[0]?.created_at ?? null },
        review, sources, hasDependency, modelName,
        priorCases: async () => {
            if (!ticket.category_id) return [];
            const { data, error } = await db.from('tickets').select('ticket_number,title,resolution_notes')
                .eq('property_id', row.property_id).or(`organization_id.eq.${row.organization_id},organization_id.is.null`)
                .eq('category_id', ticket.category_id)
                .in('status', ['resolved', 'closed', 'completed']).neq('id', ticket.id).order('resolved_at', { ascending: false }).limit(3);
            if (error) throw error;
            return (data ?? []).map(item => ({ number: item.ticket_number, title: item.title, resolution: item.resolution_notes }));
        },
    });
    if (savedResult.data) {
        for (let page = 0; page < 10; page++) {
            const comments = await db.from('ticket_comments').select('id,comment,created_at').eq('ticket_id', ticket.id)
                .gt('created_at', savedResult.data.checked_at).order('created_at').order('id').range(page * 100, page * 100 + 99);
            if (comments.error) throw comments.error;
            for (const comment of comments.data ?? []) await note(row, `reply:${comment.id}`, 'pratiksha', 'reply',
                `Ticket comment received: ${comment.comment.slice(0, 500)}`, [{ source: `comment:${comment.id}` }]);
            if ((comments.data ?? []).length < 100) break;
            if (page === 9) throw new Error('Too many new comments to record in one review.');
        }
    }
    const fingerprint = pratikshaFingerprint([ticket.status, ticket.updated_at, ticket.sla_deadline, ticket.sla_paused,
        ticket.vendor_procurement_status, ticket.material_requests, sources.map(source => source.id), decision.action]);
    const checkedAt = now.toISOString();
    const urgent = ['Recorded deadline at risk', 'Past recorded deadline'].includes(review.sla.label);
    const nextCheckAt = nextPratikshaCheck(review.followUpAt, config.follow_up_minutes, now, urgent);
    const snapshot = { ...review, decision, checkedAt, nextCheckAt, mode: config.mode, propertyId: row.property_id };
    const currentConfig = await db.from('pratiksha_property_config').select('mode,push_enabled').eq('organization_id', row.organization_id)
        .eq('property_id', row.property_id).maybeSingle();
    if (currentConfig.error) throw currentConfig.error;
    if (!currentConfig.data || currentConfig.data.mode === 'off') return;
    const assessment = assessmentNote(review, decision);
    await note(row, `assessment:v2:${ticket.id}:${fingerprint}`, 'pratiksha', 'assessment', assessment.body, assessment.evidence);

    let iraReports: string[] = [];
    if (decision.action === 'ira' && hasDependency) {
        const reference = ticket.material_requests.find(request => !['delivered', 'rejected', 'cancelled'].includes(request.status ?? ''))?.id || ticket.ticket_number;
        if (reference) {
            await note(row, `handoff:${ticket.id}:${fingerprint}`, 'pratiksha', 'handoff', `Asked Ira to check purchase mail for ${reference} and report verified correspondence.`);
            const iraRun = await startRun({ orgId: row.organization_id, agentKey: 'ira', module: 'procurement', trigger: 'cron',
                runKey: `pratiksha-${ticket.id}-${Math.floor(now.getTime() / 900_000)}` });
            if (!iraRun.deduped) {
                try {
                    const step = await iraRun.step('Checking linked purchase mail', 'fetch');
                    iraReports = await iraMail(row, reference, ticket.material_requests.some(request => request.id === reference) ? 'material' : 'vendor', fingerprint);
                    await step.ok();
                    await finishRun(iraRun.runId, { status: 'succeeded', entity_ref: reference, outcome_summary: 'Purchase-mail evidence checked' });
                } catch (error) {
                    await finishRun(iraRun.runId, { status: 'failed', entity_ref: reference,
                        error: error instanceof Error ? error.message.slice(0, 300) : 'Purchase-mail check failed' });
                    await note(row, `ira-error:${ticket.id}:${fingerprint}`, 'ira', 'handoff', 'Ira could not complete this purchase-mail check.');
                }
            }
        }
    }
    const record = { ticket_id: ticket.id, organization_id: row.organization_id, property_id: row.property_id, checked_at: checkedAt, review: snapshot };
    const inserted = await db.from('pratiksha_ticket_reviews').upsert(record, { onConflict: 'ticket_id', ignoreDuplicates: true });
    if (inserted.error) throw inserted.error;
    const updated = await db.from('pratiksha_ticket_reviews').update({ checked_at: checkedAt, review: snapshot })
        .eq('ticket_id', ticket.id).eq('organization_id', row.organization_id).eq('property_id', row.property_id).lt('checked_at', checkedAt);
    if (updated.error) throw updated.error;
    const recipient = await verifiedRecipient(ticket, hasDependency);
    const reportedMilestone = iraReports.some(report => ['Delivery reported', 'Visit reported arranged', 'Work reported complete'].includes(report));
    if ((decision.action !== 'push' && !reportedMilestone) || !recipient) return;
    const message = reportedMilestone ? `Ira found purchase mail reporting progress on ${ticket.ticket_number}. Please verify it and update the linked request in FMS.`
        : hasDependency ? `Please update ${ticket.ticket_number} in FMS with the vendor or material status and confirmed ETA.`
            : `Please update ${ticket.ticket_number} in FMS with current progress, blocker and expected completion time.`;
    const eventKey = `push:${ticket.id}:${recipient}:${Math.floor(now.getTime() / (config.follow_up_minutes * 60_000))}`;
    await note(row, `draft:${eventKey}`, 'pratiksha', 'draft', `Proposed push to ${names.get(recipient) ?? 'ticket owner'}: ${message}`);
    const previous = savedResult.data as { checked_at: string; review: { mode?: string } } | null;
    if (currentConfig.data.mode !== 'live' || !currentConfig.data.push_enabled || agent.status !== 'live'
        || !previous || previous.review?.mode !== 'live' || previous.checked_at < config.updated_at) return;
    if (priorPushes[0] && now.getTime() - Date.parse(priorPushes[0].created_at) < config.follow_up_minutes * 60_000) return;
    const outbox = await db.rpc('pratiksha_queue_push', { p_organization_id: row.organization_id, p_property_id: row.property_id,
        p_ticket_id: ticket.id, p_recipient_id: recipient, p_event_key: eventKey, p_title: `Pratiksha · ${ticket.ticket_number}`,
        p_message: message });
    if (outbox.error) throw outbox.error;
}

export async function runPratikshaPortfolio() {
    const due = await db.rpc('pratiksha_due_tickets', { batch_limit: 6 });
    if (due.error) throw due.error;
    const failures: string[] = [];
    const reviewOne = async (row: Due) => {
        const run = await startRun({ orgId: row.organization_id, agentKey: 'pratiksha', module: 'tickets', trigger: 'cron',
            runKey: `ticket-${row.ticket_id}-${Math.floor(Date.now() / 60_000)}` });
        if (run.deduped) return;
        try {
            const step = await run.step('Reviewing ticket evidence', 'fetch');
            await reviewPratikshaTicket(row);
            await step.ok();
            await finishRun(run.runId, { status: 'succeeded', entity_ref: row.ticket_id, outcome_summary: 'Ticket review saved' });
        } catch (error) {
            const message = error instanceof Error ? error.message : 'review failed';
            failures.push(`${row.ticket_id}: ${message}`);
            await finishRun(run.runId, { status: 'failed', entity_ref: row.ticket_id, error: message.slice(0, 300) });
        }
    };
    const dueRows = (due.data ?? []) as Due[];
    for (let offset = 0; offset < dueRows.length; offset += 3) await Promise.all(dueRows.slice(offset, offset + 3).map(reviewOne));
    const claimed = await db.rpc('pratiksha_claim_push', { batch_limit: 12 });
    if (claimed.error) throw claimed.error;
    for (const item of claimed.data ?? []) {
        try {
            const [config, agent, ticket, member, orgMember, property] = await Promise.all([
                db.from('pratiksha_property_config').select('mode,push_enabled').eq('organization_id', item.organization_id).eq('property_id', item.property_id).maybeSingle(),
                db.from('oem_agents').select('status').eq('organization_id', item.organization_id).eq('agent_key', 'pratiksha').maybeSingle(),
                db.from('tickets').select('status,assigned_to,assigned_procurement_user_id,property_id,material_requests(assignee_uid,status)')
                    .eq('id', item.ticket_id).eq('property_id', item.property_id)
                    .or(`organization_id.eq.${item.organization_id},organization_id.is.null`).maybeSingle(),
                db.from('property_memberships').select('user_id').eq('property_id', item.property_id).eq('user_id', item.recipient_id).eq('is_active', true).not('role', 'in', '(tenant,super_tenant)').limit(1),
                db.from('organization_memberships').select('user_id').eq('organization_id', item.organization_id).eq('user_id', item.recipient_id).eq('is_active', true).not('role', 'in', '(tenant,super_tenant)').limit(1),
                db.from('properties').select('id').eq('id', item.property_id).eq('organization_id', item.organization_id).eq('is_active', true).maybeSingle(),
            ]);
            if (config.error || agent.error || ticket.error || member.error || orgMember.error || property.error) throw config.error || agent.error || ticket.error || member.error || orgMember.error || property.error;
            const currentOwner = ticket.data && [ticket.data.assigned_to, ticket.data.assigned_procurement_user_id,
                ...(ticket.data.material_requests ?? []).filter(request => !['delivered', 'rejected', 'cancelled'].includes(request.status ?? '')).map(request => request.assignee_uid)]
                .includes(item.recipient_id);
            if (config.data?.mode !== 'live' || !config.data.push_enabled || agent.data?.status !== 'live' || !ticket.data || !property.data
                || ['resolved', 'closed', 'completed', 'pending_validation'].includes(ticket.data.status)
                || (!member.data?.length && !orgMember.data?.length) || !currentOwner) {
                await db.from('pratiksha_push_outbox').update({ status: 'cancelled', updated_at: new Date().toISOString() }).eq('id', item.id).eq('status', 'processing');
                continue;
            }
            const result = await NotificationService.sendOutboxPush({ deliveryId: item.id, userId: item.recipient_id,
                organizationId: item.organization_id, propertyId: item.property_id, ticketId: item.ticket_id,
                type: 'pratiksha_follow_up', title: item.title, message: item.message,
                deepLink: `/tickets/${item.ticket_id}?from=pratiksha`, priority: 'HIGH' });
            const status = result.success ? 'sent' : 'ambiguous';
            await db.from('pratiksha_push_outbox').update({ status, updated_at: new Date().toISOString() }).eq('id', item.id).eq('status', 'processing');
            await note(item, `${status}:${item.event_key}`, 'pratiksha', result.success ? 'push_sent' : 'push_failed',
                result.success ? `Follow-up notification recorded for the verified ticket contact. Push was attempted on registered devices: ${item.message}`
                    : 'Push outcome needs review before any retry.');
        } catch (error) {
            await db.from('pratiksha_push_outbox').update({ status: 'ambiguous', updated_at: new Date().toISOString() }).eq('id', item.id).eq('status', 'processing');
            failures.push(`${item.id}: ${error instanceof Error ? error.message : 'push failed'}`);
        }
    }
    return { reviewed: (due.data ?? []).length, pushProcessed: (claimed.data ?? []).length, failures };
}
