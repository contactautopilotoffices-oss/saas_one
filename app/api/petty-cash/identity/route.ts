import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/backend/lib/supabase/admin';
import { resolvePettyCashAccess, isPettyCashAccessError, readOrgId } from '@/backend/lib/pettyCash/access';
import { pcError, isUuid } from '@/backend/lib/pettyCash/api';

/**
 * Who a petty cash person is (contact and HR details), shown when their name is clicked in a request.
 * Only people who take part in petty cash in this organization can be looked up: the requester, allocator or
 * approver of a request on a property the viewer can see, or someone in the property or department routing.
 */
export async function GET(request: NextRequest) {
    const access = await resolvePettyCashAccess(request, readOrgId(request));
    if (isPettyCashAccessError(access)) return access;
    const userId = new URL(request.url).searchParams.get('user_id') || '';
    if (!isUuid(userId)) return NextResponse.json({ error: 'Valid user_id required' }, { status: 400 });

    const org = access.organizationId;
    const [onRequest, onProperty, onDepartment] = await Promise.all([
        access.propertyIds.length
            ? supabaseAdmin.from('petty_cash_requests').select('id', { count: 'exact', head: true }).eq('organization_id', org).in('property_id', access.propertyIds)
                .or(`requester_id.eq.${userId},assigned_allocator_id.eq.${userId},assigned_approver_id.eq.${userId}`)
            : Promise.resolve({ count: 0, error: null }),
        supabaseAdmin.from('petty_cash_property_assignments').select('id', { count: 'exact', head: true }).eq('organization_id', org).eq('user_id', userId),
        // The department table may not exist on every database yet; then it simply grants nothing.
        Promise.resolve(supabaseAdmin.from('petty_cash_department_assignments').select('id', { count: 'exact', head: true }).eq('organization_id', org)
            .or(`allocator_id.eq.${userId},approver_id.eq.${userId}`)).catch(() => ({ count: 0, error: null })),
    ]);
    if (onRequest.error) return pcError(onRequest.error);
    if (onProperty.error) return pcError(onProperty.error);
    if (!onRequest.count && !onProperty.count && !onDepartment.count) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });

    const [user, profile] = await Promise.all([
        supabaseAdmin.from('users').select('id,full_name,email,phone').eq('id', userId).maybeSingle(),
        supabaseAdmin.from('employee_profiles').select('employee_code,designation,department').eq('user_id', userId).or('is_active.eq.true,is_active.is.null').limit(1).maybeSingle(),
    ]);
    if (user.error) return pcError(user.error);
    if (!user.data) return NextResponse.json({ error: 'Not found' }, { status: 404 });
    // HR details are extra context: without a profile the contact details still show.
    const hr = profile.error ? null : profile.data;
    return NextResponse.json({
        person: {
            id: user.data.id, full_name: user.data.full_name, email: user.data.email, phone: user.data.phone,
            employee_code: hr?.employee_code ?? null, designation: hr?.designation ?? null, department: hr?.department ?? null,
        },
    });
}
