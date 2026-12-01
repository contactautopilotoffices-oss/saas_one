import { NextRequest, NextResponse } from 'next/server';
import { resolveCrmAccess, isCrmAccessError, readOrgId } from '@/backend/lib/crm/access';
import { getAbmClient, isMissingColumnError } from '@/backend/lib/crm/abmClient';
import { isCallOutcome } from '@/frontend/lib/crm/abmCadence';

/**
 * POST /api/crm/abm/leads/[id]/called — log that a call was made.
 *
 * Body: { outcome } where outcome is one of CALL_OUTCOMES.
 *
 * Calls abm_mark_called, which stamps called_at, stores the outcome and moves
 * the lead's stage to "called" if it was earlier than that. Stamping called_at
 * is what clears the "Call now" flag on the tracker and stops the hourly
 * alert, so an unlogged call keeps looking like a call nobody made.
 */

export async function POST(
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    const { id } = await params;

    const access = await resolveCrmAccess(request, readOrgId(request));
    if (isCrmAccessError(access)) return access;
    if (!access.isAdmin) {
        return NextResponse.json({ error: 'ABM is restricted to CRM admins' }, { status: 403 });
    }

    const body = (await request.json().catch(() => null)) as { outcome?: unknown } | null;
    if (!body || !isCallOutcome(body.outcome)) {
        return NextResponse.json({ error: 'Pick a call outcome' }, { status: 400 });
    }

    const abm = getAbmClient();
    if (!abm) {
        return NextResponse.json({ error: 'ABM is not connected on this deployment' }, { status: 503 });
    }

    // Confirm the lead is one this organization may touch before writing.
    // A database that predates organization_id cannot be scoped, which the
    // tracker already warns about; the same fallback applies here.
    let found = await abm
        .from('abm_leads')
        .select('id, called_at')
        .eq('id', id)
        .eq('organization_id', access.organizationId)
        .maybeSingle();
    if (found.error && isMissingColumnError(found.error)) {
        found = await abm.from('abm_leads').select('id, called_at').eq('id', id).maybeSingle();
    }
    if (found.error) {
        console.error('[crm/abm/called] read failed:', found.error.message);
        return NextResponse.json({ error: 'Could not read that lead' }, { status: 502 });
    }
    if (!found.data) return NextResponse.json({ error: 'No such lead' }, { status: 404 });

    const { error } = await abm.rpc('abm_mark_called', { p_lead: id, p_outcome: body.outcome });
    if (error) {
        console.error('[crm/abm/called] mark failed:', error.message);
        return NextResponse.json({ error: 'Could not log the call' }, { status: 502 });
    }

    return NextResponse.json({ ok: true, id, outcome: body.outcome });
}
