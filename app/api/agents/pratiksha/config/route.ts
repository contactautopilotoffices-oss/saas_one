import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { resolveCommandCenterAccess, isCommandCenterAccessError, readOrgId } from '@/backend/lib/commandCenter/access';
import { supabaseAdmin } from '@/backend/lib/supabase/admin';

const input = z.object({
    propertyId: z.string().uuid(), mode: z.enum(['off', 'review', 'live']), pushEnabled: z.boolean(),
    followUpMinutes: z.number().int().min(15).max(1440), staleHours: z.number().int().min(1).max(720),
    maxPushPerTicket: z.number().int().min(1).max(10),
}).strict();

async function accessFor(request: NextRequest) {
    const access = await resolveCommandCenterAccess(request, readOrgId(request));
    if (isCommandCenterAccessError(access)) return access;
    if (!access.isSuperAdmin && !access.roles.includes('org_admin')) {
        return NextResponse.json({ error: 'Pratiksha settings require organization admin access.' }, { status: 403 });
    }
    return access;
}

export async function GET(request: NextRequest) {
    const access = await accessFor(request);
    if (isCommandCenterAccessError(access)) return access;
    const result = await supabaseAdmin.from('pratiksha_property_config').select('*')
        .eq('organization_id', access.organizationId).in('property_id', access.propertyIds);
    if (result.error) return NextResponse.json({ error: 'Could not load Pratiksha property settings.' }, { status: 500 });
    const byProperty = new Map((result.data ?? []).map(row => [row.property_id, row]));
    return NextResponse.json({ properties: access.properties.map(property => ({ ...property,
        config: byProperty.get(property.id) ?? { mode: 'off', push_enabled: false, follow_up_minutes: 120, stale_hours: 24, max_push_per_ticket: 3 },
    })) }, { headers: { 'Cache-Control': 'private, no-store' } });
}

export async function PATCH(request: NextRequest) {
    const access = await accessFor(request);
    if (isCommandCenterAccessError(access)) return access;
    const parsed = input.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: 'Invalid Pratiksha property settings.' }, { status: 400 });
    const value = parsed.data;
    if (!access.propertyIds.includes(value.propertyId)) return NextResponse.json({ error: 'Property is outside this organization.' }, { status: 403 });
    const { data: property, error: propertyError } = await supabaseAdmin.from('properties').select('id').eq('id', value.propertyId)
        .eq('organization_id', access.organizationId).eq('is_active', true).maybeSingle();
    if (propertyError || !property) return NextResponse.json({ error: 'Property is unavailable.' }, { status: 404 });
    const { error } = await supabaseAdmin.from('pratiksha_property_config').upsert({ property_id: value.propertyId,
        organization_id: access.organizationId, mode: value.mode, push_enabled: value.pushEnabled,
        follow_up_minutes: value.followUpMinutes, stale_hours: value.staleHours, max_push_per_ticket: value.maxPushPerTicket,
        updated_by: access.user.id, updated_at: new Date().toISOString() }, { onConflict: 'property_id' });
    if (error) return NextResponse.json({ error: 'Could not save Pratiksha property settings.' }, { status: 500 });
    return NextResponse.json({ ok: true });
}
