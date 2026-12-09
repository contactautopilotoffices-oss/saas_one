/**
 * GET   /api/vms/[propertyId]/visits/[visitId]   visit + its event trail (reception; host for own visitor)
 * PATCH /api/vms/[propertyId]/visits/[visitId]   { action, reason? }
 *   approve   host (own visitor) or reception: approval only — the visitor is NOT let in yet
 *   reject    host (own visitor) or reception
 *   admit     reception: PENDING_APPROVAL -> CHECKED_IN (needs approval, or a written override)
 *   checkout  reception
 *   close     reception: MANUALLY_CLOSED, reason required (forgot to check out, left by another gate)
 */
import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/backend/lib/supabase/admin';
import { requireVms, isResponse, jsonError, isUuid, atLeast } from '@/backend/lib/vms/context';
import { transitionVisit, logVisitEvent } from '@/backend/lib/vms/visits';
import { notifyHostArrived } from '@/backend/lib/vms/notify';
import { readJson, text, handleError } from '@/backend/lib/vms/http';

type Params = { params: Promise<{ propertyId: string; visitId: string }> };

async function loadVisit(propertyId: string, visitId: string) {
    if (!isUuid(visitId)) return null;
    const { data } = await supabaseAdmin.from('visitor_logs').select('*').eq('id', visitId).eq('property_id', propertyId).maybeSingle();
    return data as Record<string, any> | null;
}

export async function GET(request: Request, { params }: Params) {
    const { propertyId, visitId } = await params;
    const ctx = await requireVms(request, propertyId, 'host');
    if (isResponse(ctx)) return ctx;
    const visit = await loadVisit(propertyId, visitId);
    if (!visit) return jsonError('Visit not found', 404);
    if (!atLeast(ctx.level, 'reception') && visit.host_id !== ctx.caller.userId && visit.whom_to_meet_uid !== ctx.caller.userId) return jsonError('Not your visitor.', 403);
    const { data: events } = await supabaseAdmin.from('vms_visit_events')
        .select('event_type, from_state, to_state, actor_kind, reason, created_at')
        .eq('visit_id', visitId)
        .order('created_at', { ascending: true })
        .limit(100);
    return NextResponse.json({ visit, events: events ?? [] });
}

export async function PATCH(request: Request, { params }: Params) {
    const { propertyId, visitId } = await params;
    const ctx = await requireVms(request, propertyId, 'host');
    if (isResponse(ctx)) return ctx;
    const body = await readJson(request);
    const action = String(body.action || '');
    const reason = text(body.reason, 300);
    const visit = await loadVisit(propertyId, visitId);
    if (!visit) return jsonError('Visit not found', 404);

    const isReception = atLeast(ctx.level, 'reception');
    const isHost = visit.host_id === ctx.caller.userId || visit.whom_to_meet_uid === ctx.caller.userId;
    const actor = { actorId: ctx.caller.userId, actorKind: 'user' as const };

    try {
        if (action === 'approve' || action === 'reject') {
            if (!isReception && !isHost) return jsonError('Only the host or reception can decide this.', 403);
            if (visit.visit_state !== 'PENDING_APPROVAL') return jsonError('This visit is not waiting for approval.', 409);
            if (action === 'reject') {
                const updated = await transitionVisit({ visitId, to: 'REJECTED', ...actor, reason });
                return NextResponse.json({ visit: updated });
            }
            // Approval only. The trigger sends VISITOR_APPROVED to reception; reception then lets them in.
            const { data, error } = await supabaseAdmin.from('visitor_logs')
                .update({ approval_status: 'approved' })
                .eq('id', visitId)
                .eq('visit_state', 'PENDING_APPROVAL')
                .select('*')
                .maybeSingle();
            if (error) throw error;
            await logVisitEvent({ visitId, organizationId: ctx.property.organization_id, propertyId, type: 'APPROVED_BY', ...actor, reason, details: { as: isHost ? 'host' : 'reception' } });
            return NextResponse.json({ visit: data });
        }

        if (!isReception) return jsonError('Only reception can do this.', 403);

        if (action === 'admit') {
            const approved = visit.approval_status === 'approved';
            if (!approved && !reason) return jsonError('Not approved yet. Wait for the host, or give a reason to let them in.', 409, { code: 'not_approved' });
            const updated = await transitionVisit({ visitId, to: 'CHECKED_IN', ...actor, reason: approved ? null : reason, details: approved ? {} : { override: 'approval' } });
            if (!approved) {
                await logVisitEvent({ visitId, organizationId: ctx.property.organization_id, propertyId, type: 'OVERRIDE', ...actor, reason, details: { skipped: ['approval'] } });
            }
            void notifyHostArrived({
                visitId, hostId: visit.host_id ?? null, organizationId: ctx.property.organization_id, propertyId,
                propertyName: ctx.property.name || 'the property', visitorName: visit.name, company: visit.coming_from ?? null,
            }).catch(() => undefined);
            return NextResponse.json({ visit: updated });
        }
        if (action === 'checkout') {
            const updated = await transitionVisit({ visitId, to: 'CHECKED_OUT', ...actor, reason });
            return NextResponse.json({ visit: updated });
        }
        if (action === 'close') {
            if (!reason || reason.length < 4) return jsonError('Say why the visit is being closed.', 400);
            const updated = await transitionVisit({ visitId, to: 'MANUALLY_CLOSED', ...actor, reason });
            return NextResponse.json({ visit: updated });
        }
        return jsonError('Unknown action.', 400);
    } catch (e) {
        return handleError(e, `visit ${action}`);
    }
}
