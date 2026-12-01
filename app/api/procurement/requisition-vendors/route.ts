import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/frontend/utils/supabase/admin';
import { resolveCaller, isCallerError, forbidden, isInternalOrgMember } from '@/backend/lib/auth/callerAccess';
import { isProcurementAdmin } from '@/backend/lib/auth/procurementAccess';

export async function GET(request: NextRequest) {
    try {
        const { searchParams } = new URL(request.url);
        const organizationId = searchParams.get('organization_id');
        const includeInactive = searchParams.get('include_inactive') === 'true';

        if (!organizationId) {
            return NextResponse.json({ error: 'organization_id is required' }, { status: 400 });
        }

        const caller = await resolveCaller(request);
        if (isCallerError(caller)) return caller;
        if (!(await isInternalOrgMember(caller, organizationId))) {
            return forbidden('Forbidden: no access to this organization');
        }

        const admin = createAdminClient();
        let query = admin
            .from('vendor_profiles')
            .select('id, organization_id, vendor_name, contact_name, contact_email, contact_phone, whatsapp_number, is_requisition_vendor, is_active, notes, created_at, updated_at')
            .eq('organization_id', organizationId)
            .order('vendor_name', { ascending: true });

        if (!includeInactive) {
            query = query.eq('is_active', true);
        }

        const { data, error } = await query;
        if (error) throw error;

        return NextResponse.json({ vendors: data || [] });
    } catch (err: any) {
        console.error('[Requisition Vendors GET]', err);
        return NextResponse.json({ error: err.message || 'Internal server error' }, { status: 500 });
    }
}

export async function POST(request: NextRequest) {
    try {
        const body = await request.json();
        const { organization_id, vendor_name, contact_name, contact_email, whatsapp_number, contact_phone, notes } = body;

        if (!organization_id || !vendor_name?.trim()) {
            return NextResponse.json({ error: 'organization_id and vendor_name are required' }, { status: 400 });
        }

        const caller = await resolveCaller(request);
        if (isCallerError(caller)) return caller;
        if (!isProcurementAdmin(caller, organization_id)) {
            return forbidden('Forbidden: procurement or admin access is required');
        }

        const cleanPhone = (whatsapp_number || contact_phone || '').trim() || null;
        const admin = createAdminClient();
        const { data, error } = await admin
            .from('vendor_profiles')
            .insert({
                organization_id,
                vendor_name: vendor_name.trim(),
                contact_name: contact_name?.trim() || vendor_name.trim(),
                contact_email: contact_email?.trim() || null,
                contact_phone: (contact_phone || cleanPhone)?.trim() || null,
                whatsapp_number: cleanPhone,
                is_requisition_vendor: true,
                is_active: true,
                notes: notes?.trim() || null,
                created_by: caller.user.id,
            })
            .select()
            .single();

        if (error) throw error;
        return NextResponse.json({ success: true, vendor: data });
    } catch (err: any) {
        console.error('[Requisition Vendors POST]', err);
        return NextResponse.json({ error: err.message || 'Internal server error' }, { status: 500 });
    }
}

export async function PATCH(request: NextRequest) {
    try {
        const body = await request.json();
        const { id, organization_id, vendor_name, contact_name, contact_email, whatsapp_number, contact_phone, is_active, is_requisition_vendor, notes } = body;

        if (!id || !organization_id) {
            return NextResponse.json({ error: 'id and organization_id are required' }, { status: 400 });
        }

        const caller = await resolveCaller(request);
        if (isCallerError(caller)) return caller;
        if (!isProcurementAdmin(caller, organization_id)) {
            return forbidden('Forbidden: procurement or admin access is required');
        }

        const patch: Record<string, any> = { updated_at: new Date().toISOString() };
        if (vendor_name !== undefined) patch.vendor_name = vendor_name.trim();
        if (contact_name !== undefined) patch.contact_name = contact_name?.trim() || null;
        if (contact_email !== undefined) patch.contact_email = contact_email?.trim() || null;
        if (whatsapp_number !== undefined) patch.whatsapp_number = whatsapp_number?.trim() || null;
        if (contact_phone !== undefined) patch.contact_phone = contact_phone?.trim() || null;
        if (is_active !== undefined) patch.is_active = Boolean(is_active);
        if (is_requisition_vendor !== undefined) patch.is_requisition_vendor = Boolean(is_requisition_vendor);
        if (notes !== undefined) patch.notes = notes?.trim() || null;

        const admin = createAdminClient();
        const { data, error } = await admin
            .from('vendor_profiles')
            .update(patch)
            .eq('id', id)
            .eq('organization_id', organization_id)
            .select()
            .single();

        if (error) throw error;
        return NextResponse.json({ success: true, vendor: data });
    } catch (err: any) {
        console.error('[Requisition Vendors PATCH]', err);
        return NextResponse.json({ error: err.message || 'Internal server error' }, { status: 500 });
    }
}
