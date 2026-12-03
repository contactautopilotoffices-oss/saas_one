import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/backend/lib/supabase/admin';
import {
    resolveReimbAccess,
    readOrgId,
    getOrgReimbSettings,
    resolveCostMapping,
    type CostMappingRule,
} from '@/backend/lib/reimbursements/access';

export async function GET(request: NextRequest) {
    const access = await resolveReimbAccess(request, readOrgId(request));
    if (access instanceof NextResponse) return access;

    if (!access.canPay && !access.isAdmin) {
        return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    const settings = await getOrgReimbSettings(access.organizationId);
    const { data: items, error } = await supabaseAdmin
        .from('reimbursement_items')
        .select('id, category, property_name, amount, status, cost_center, gl_code, ai_check')
        .eq('organization_id', access.organizationId)
        .in('status', ['approved', 'paid', 'pending', 'bill_requested']);

    if (error) return NextResponse.json({ error: error.message }, { status: 500 });

    const byCostCenter = new Map<string, { cost_center: string; gl_code: string; total: number; count: number }>();
    let unmappedCount = 0;
    let unmappedAmount = 0;
    let aiTokens = 0;
    let aiCostUsd = 0;
    let aiCheckedCount = 0;

    for (const it of items || []) {
        const ai = it.ai_check as { tokens?: number; cost_usd?: number } | null;
        if (ai && typeof ai.tokens === 'number') {
            aiCheckedCount++;
            aiTokens += ai.tokens;
            aiCostUsd += Number(ai.cost_usd || 0);
        }

        if (it.status !== 'approved' && it.status !== 'paid') continue;
        const amt = Number(it.amount || 0);
        const mapped = it.cost_center
            ? { cost_center: it.cost_center as string, gl_code: (it.gl_code as string) || '' }
            : resolveCostMapping(it.category || 'Misc', it.property_name, settings.cost_mappings);

        if (!mapped.cost_center) {
            unmappedCount++;
            unmappedAmount += amt;
            continue;
        }
        const key = `${mapped.cost_center}|${mapped.gl_code || ''}`;
        const prev = byCostCenter.get(key) || {
            cost_center: mapped.cost_center,
            gl_code: mapped.gl_code || '',
            total: 0,
            count: 0,
        };
        prev.total += amt;
        prev.count += 1;
        byCostCenter.set(key, prev);
    }

    return NextResponse.json({
        cost_mappings: settings.cost_mappings,
        categories: settings.categories,
        breakdown: [...byCostCenter.values()].sort((a, b) => b.total - a.total),
        unmapped: { count: unmappedCount, amount: unmappedAmount },
        ai_usage: { checked_count: aiCheckedCount, tokens: aiTokens, cost_usd: Number(aiCostUsd.toFixed(6)) },
    });
}

export async function POST(request: NextRequest) {
    const body = await request.json().catch(() => null);
    if (!body) return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });

    const access = await resolveReimbAccess(request, readOrgId(request, body));
    if (access instanceof NextResponse) return access;

    if (!access.canPay && !access.isAdmin) {
        return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    const rules: CostMappingRule[] = Array.isArray(body.cost_mappings)
        ? body.cost_mappings
            .filter((r: Record<string, unknown>) => r && String(r.category || '').trim() && String(r.cost_center || '').trim())
            .map((r: Record<string, unknown>, i: number) => ({
                id: String(r.id || `rule_${Date.now()}_${i}`),
                category: String(r.category).trim(),
                property_name: r.property_name ? String(r.property_name).trim() : '',
                cost_center: String(r.cost_center).trim(),
                gl_code: r.gl_code ? String(r.gl_code).trim() : '',
                department: r.department ? String(r.department).trim() : '',
            }))
        : [];

    const existing = await getOrgReimbSettings(access.organizationId);
    const { error: upErr } = await supabaseAdmin
        .from('reimbursement_settings')
        .upsert(
            {
                organization_id: access.organizationId,
                categories: existing.categories,
                payment_modes: existing.payment_modes,
                bill_required_above: existing.bill_required_above,
                allow_custom_columns: existing.allow_custom_columns,
                columns: existing.columns,
                cost_mappings: rules,
                updated_by: access.user.id,
                updated_at: new Date().toISOString(),
            },
            { onConflict: 'organization_id' },
        );

    if (upErr) return NextResponse.json({ error: upErr.message }, { status: 500 });

    // Apply rules to existing items if requested
    let updatedItems = 0;
    if (body.apply_to_existing) {
        const { data: items } = await supabaseAdmin
            .from('reimbursement_items')
            .select('id, category, property_name')
            .eq('organization_id', access.organizationId);

        for (const it of items || []) {
            const mapped = resolveCostMapping(it.category || 'Misc', it.property_name, rules);
            if (mapped.cost_center) {
                await supabaseAdmin
                    .from('reimbursement_items')
                    .update({ cost_center: mapped.cost_center, gl_code: mapped.gl_code })
                    .eq('id', it.id);
                updatedItems++;
            }
        }
    }

    return NextResponse.json({ cost_mappings: rules, updated_items: updatedItems });
}
