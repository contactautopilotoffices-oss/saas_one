import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/backend/lib/supabase/admin';
import {
    resolveReimbAccess,
    readOrgId,
    getOrgReimbSettings,
    DEFAULT_CATEGORIES,
    DEFAULT_PAYMENT_MODES,
    DEFAULT_COLUMNS,
} from '@/backend/lib/reimbursements/access';

export async function GET(request: NextRequest) {
    const access = await resolveReimbAccess(request, readOrgId(request));
    if (access instanceof NextResponse) return access;

    const settings = await getOrgReimbSettings(access.organizationId);
    return NextResponse.json({
        settings,
        permissions: { isAdmin: access.isAdmin, canPay: access.canPay },
    });
}

export async function PUT(request: NextRequest) {
    const body = await request.json().catch(() => null);
    if (!body) return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });

    const access = await resolveReimbAccess(request, readOrgId(request, body));
    if (access instanceof NextResponse) return access;

    if (!access.canPay && !access.isAdmin) {
        return NextResponse.json({ error: 'Forbidden: only admins or accounts can update reimbursement settings' }, { status: 403 });
    }

    const categories = Array.isArray(body.categories)
        ? body.categories.map((c: unknown) => String(c).trim()).filter(Boolean)
        : DEFAULT_CATEGORIES;
    const payment_modes = Array.isArray(body.payment_modes)
        ? body.payment_modes.map((m: unknown) => String(m).trim()).filter(Boolean)
        : DEFAULT_PAYMENT_MODES;
    const bill_required_above = Math.max(0, Number(body.bill_required_above ?? 0) || 0);
    const allow_custom_columns = body.allow_custom_columns !== false;
    const cost_mappings = Array.isArray(body.cost_mappings) ? body.cost_mappings : undefined;
    const columns = Array.isArray(body.columns) && body.columns.length ? body.columns : DEFAULT_COLUMNS;

    const { data, error } = await supabaseAdmin
        .from('reimbursement_settings')
        .upsert(
            {
                organization_id: access.organizationId,
                categories,
                payment_modes,
                bill_required_above,
                allow_custom_columns,
                ...(cost_mappings !== undefined ? { cost_mappings } : {}),
                columns,
                updated_by: access.user.id,
                updated_at: new Date().toISOString(),
            },
            { onConflict: 'organization_id' },
        )
        .select('*')
        .single();

    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ settings: data });
}
