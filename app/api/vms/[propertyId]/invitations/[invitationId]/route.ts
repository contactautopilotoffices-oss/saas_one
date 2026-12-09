/**
 * PATCH /api/vms/[propertyId]/invitations/[invitationId]
 *   { action: 'approve' }            host (own) or reception: issues the QR pass
 *   { action: 'reject', reason? }    host (own) or reception
 *   { action: 'cancel', reason? }    host (own) or reception
 *   { action: 'resend' }             host (own) or reception: new registration link (old one stops working)
 */
import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/backend/lib/supabase/admin';
import { requireVms, isResponse, loadSettings, jsonError, isUuid, atLeast } from '@/backend/lib/vms/context';
import { getInvitation, issuePass, messageFor, hostName, newToken, tokenHash, registerUrl, OPEN_STATES } from '@/backend/lib/vms/invitations';
import { sendInvitation, sendVisitUpdate } from '@/backend/lib/vms/notify';
import { readJson, text, handleError, todayIST } from '@/backend/lib/vms/http';

type Params = { params: Promise<{ propertyId: string; invitationId: string }> };

export async function PATCH(request: Request, { params }: Params) {
    const { propertyId, invitationId } = await params;
    const ctx = await requireVms(request, propertyId, 'host');
    if (isResponse(ctx)) return ctx;
    if (!isUuid(invitationId)) return jsonError('Invitation not found', 404);
    const inv = await getInvitation(propertyId, invitationId);
    if (!inv) return jsonError('Invitation not found', 404);
    if (!atLeast(ctx.level, 'reception') && inv.host_user_id !== ctx.caller.userId) return jsonError('Not your invitation.', 403);

    const body = await readJson(request);
    const action = String(body.action || '');
    const reason = text(body.reason, 300);
    const propertyName = ctx.property.name || 'the property';
    const now = new Date().toISOString();

    try {
        if (action === 'approve') {
            if (inv.state !== 'PENDING_APPROVAL') return jsonError('This invitation is not waiting for approval.', 409);
            await supabaseAdmin.from('vms_invitations')
                .update({ approval_status: 'approved', approved_by: ctx.caller.userId, approved_at: now, updated_at: now })
                .eq('id', inv.id).eq('state', 'PENDING_APPROVAL');
            const pass = await issuePass({ ...inv, approval_status: 'approved' }, ['PENDING_APPROVAL'], propertyName);
            if (!pass) return jsonError('Someone else already changed this invitation. Refresh.', 409);
            return NextResponse.json({ ok: true, state: 'READY_FOR_ARRIVAL' });
        }

        if (action === 'reject' || action === 'cancel') {
            if (!(OPEN_STATES as readonly string[]).includes(inv.state)) return jsonError('This invitation is already closed.', 409);
            const patch = action === 'reject'
                ? { state: 'REJECTED', approval_status: 'rejected', rejection_reason: reason, approved_by: ctx.caller.userId, approved_at: now }
                : { state: 'CANCELLED', cancelled_by: ctx.caller.userId, cancelled_at: now, cancel_reason: reason };
            const { data } = await supabaseAdmin.from('vms_invitations')
                .update({ ...patch, pass_token_hash: null, updated_at: now })
                .eq('id', inv.id).in('state', [...OPEN_STATES]).select('id').maybeSingle();
            if (!data) return jsonError('Someone else already changed this invitation. Refresh.', 409);
            const msg = messageFor(inv, propertyName, await hostName(inv.host_user_id));
            void sendVisitUpdate({ ...msg, status: action === 'reject' ? 'rejected' : 'cancelled', note: reason || '' }).catch(() => undefined);
            return NextResponse.json({ ok: true, state: patch.state });
        }

        if (action === 'resend') {
            if (!['INVITED', 'REGISTRATION_COMPLETED'].includes(inv.state)) return jsonError('Only an invitation still waiting for the visitor can be resent.', 409);
            if (inv.visit_date < todayIST()) return jsonError('This visit date has passed.', 409);
            if (inv.send_count >= 5) return jsonError('This invitation has been sent 5 times already.', 429);
            const { settings } = await loadSettings(ctx.property);
            const token = newToken();
            const expires = new Date(Math.min(
                Date.now() + settings.timing.invite_expiry_hours * 3600_000,
                new Date(`${inv.visit_date}T23:59:59+05:30`).getTime(),
            )).toISOString();
            await supabaseAdmin.from('vms_invitations')
                .update({ token_hash: tokenHash(token), token_expires_at: expires, last_sent_at: now, send_count: inv.send_count + 1, updated_at: now })
                .eq('id', inv.id);
            const msg = messageFor(inv, propertyName, await hostName(inv.host_user_id));
            const sent = await sendInvitation({ ...msg, registerUrl: registerUrl(token) });
            return NextResponse.json({ ok: true, sent, register_url: registerUrl(token) });
        }

        return jsonError('Unknown action.', 400);
    } catch (e) {
        return handleError(e, `invitation ${action}`);
    }
}
