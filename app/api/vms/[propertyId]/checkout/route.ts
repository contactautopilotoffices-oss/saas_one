/**
 * POST /api/vms/[propertyId]/checkout   { code }   (kiosk or reception)
 * Self checkout with the 8-character code given at check-in (XXXX-XXXX), which is far
 * harder to guess than the sequential visitor ID. Checking out twice is refused cleanly.
 */
import { NextResponse } from 'next/server';
import { requireVms, isResponse, publicKioskGate, jsonError } from '@/backend/lib/vms/context';
import { findVisit, transitionVisit, normalizeCheckoutCode } from '@/backend/lib/vms/visits';
import { readJson, handleError, type PropertyParams } from '@/backend/lib/vms/http';

export async function POST(request: Request, { params }: PropertyParams) {
    const { propertyId } = await params;
    const staff = await requireVms(request, propertyId, 'reception');
    if (isResponse(staff)) {
        const gate = await publicKioskGate(request, propertyId, 'selfcheckout', 10);
        if (gate) return gate;
    }
    const body = await readJson(request);
    const code = normalizeCheckoutCode(String(body.code ?? ''));
    if (code.length !== 8) return jsonError('Enter the 8-character checkout code from your check-in.', 400);

    try {
        const visit = await findVisit(propertyId, { checkoutCode: code });
        if (!visit) return jsonError('Code not found. Please see reception.', 404);
        const updated = await transitionVisit({
            visitId: visit.id,
            to: 'CHECKED_OUT',
            actorId: isResponse(staff) ? null : staff.caller.userId,
            actorKind: isResponse(staff) ? 'kiosk' : 'user',
            reason: 'self checkout code',
        });
        return NextResponse.json({ ok: true, name: visit.name, visitor_id: visit.visitor_id, checkout_time: updated?.checkout_time ?? null });
    } catch (e) {
        return handleError(e, 'checkout');
    }
}
