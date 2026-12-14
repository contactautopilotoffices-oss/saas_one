import { NextResponse } from 'next/server';
import { forbidden, guardProperty, internalPropertyIds, isCallerError, isOrgAdmin, orgRolesIn, resolveCaller } from '@/backend/lib/auth/callerAccess';
import { supabaseAdmin } from '@/backend/lib/supabase/admin';

const fields = 'id, name, code, address, city, is_active';

export async function reportProperties(request: Request, propertyId: string | null, orgId: string | null) {
    if (propertyId && propertyId !== 'all') {
        const denied = await guardProperty(request, propertyId);
        if (denied) return denied;
        const { data, error } = await supabaseAdmin.from('properties').select(fields).eq('id', propertyId).maybeSingle();
        if (error || !data) return NextResponse.json({ error: 'Property not found' }, { status: 404 });
        return [data];
    }

    const caller = await resolveCaller(request);
    if (isCallerError(caller)) return caller;
    let query = supabaseAdmin.from('properties').select(fields).is('deleted_at', null).order('name');
    if (orgId) query = query.eq('organization_id', orgId);
    const orgWide = orgId && (isOrgAdmin(caller, orgId) || orgRolesIn(caller, orgId).includes('owner'));
    if (!orgWide) {
        const ids = internalPropertyIds(caller);
        if (!ids.length) return forbidden('No accessible properties');
        query = query.in('id', ids);
    }
    const { data, error } = await query;
    if (error) return NextResponse.json({ error: 'Could not load properties' }, { status: 500 });
    const properties = (data || []).filter(p => p.is_active !== false);
    if (!properties.length) return NextResponse.json({ error: 'No active properties available' }, { status: 404 });
    return properties;
}
