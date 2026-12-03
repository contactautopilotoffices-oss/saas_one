import { NextRequest, NextResponse, after } from 'next/server';
import { supabaseAdmin } from '@/backend/lib/supabase/admin';
import { resolveReimbAccess, readOrgId, getOrgReimbSettings, resolveCostMapping } from '@/backend/lib/reimbursements/access';
import { sendReimbOmnichannelNotification } from '@/backend/lib/reimbursements/notify';

interface IncomingItem {
    expense_date: string;
    category?: string;
    description: string;
    property_name?: string | null;
    payment_mode?: string;
    amount: number;
    bill_url?: string | null;
    bill_name?: string | null;
    bill_hash?: string | null;
    ai_check?: Record<string, unknown> | null;
    cost_center?: string | null;
    gl_code?: string | null;
    custom_fields?: Record<string, unknown>;
}

export async function GET(request: NextRequest) {
    const access = await resolveReimbAccess(request, readOrgId(request));
    if (access instanceof NextResponse) return access;

    const sp = new URL(request.url).searchParams;
    const view = sp.get('view') || 'mine'; // mine | approvals | accounts | all
    const includeMembers = sp.get('include_members') === '1';

    let query = supabaseAdmin
        .from('reimbursement_claims')
        .select(`
            *,
            employee:users!reimbursement_claims_employee_id_fkey(id, full_name, email),
            manager:users!reimbursement_claims_manager_id_fkey(id, full_name, email)
        `)
        .eq('organization_id', access.organizationId)
        .order('created_at', { ascending: false })
        .limit(200);

    if (view === 'mine') {
        query = query.eq('employee_id', access.user.id);
    } else if (view === 'approvals') {
        query = query.eq('manager_id', access.user.id).neq('status', 'draft');
    } else if (view === 'accounts') {
        if (!access.canPay && !access.isAdmin) {
            return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
        }
        query = query.in('status', ['approved', 'partially_approved', 'paid']);
    } else if (view === 'all') {
        if (!access.canPay && !access.isAdmin) {
            query = query.or(`employee_id.eq.${access.user.id},manager_id.eq.${access.user.id}`);
        }
    }

    const { data: claims, error } = await query;
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });

    let members: { id: string; full_name: string; email: string; role: string }[] | undefined;
    if (includeMembers) {
        const [{ data: orgMem }, { data: propMem }] = await Promise.all([
            supabaseAdmin
                .from('organization_memberships')
                .select('role, user:users!organization_memberships_user_id_fkey(id, full_name, email)')
                .eq('organization_id', access.organizationId),
            supabaseAdmin
                .from('property_memberships')
                .select('role, user:users!property_memberships_user_id_fkey(id, full_name, email)')
                .eq('organization_id', access.organizationId),
        ]);

        const seen = new Set<string>();
        members = [];
        for (const m of [...(orgMem || []), ...(propMem || [])]) {
            const u = Array.isArray(m.user) ? m.user[0] : m.user;
            if (!u?.id || seen.has(u.id)) continue;
            seen.add(u.id);
            members.push({
                id: u.id,
                full_name: u.full_name || u.email || 'User',
                email: u.email || '',
                role: m.role || '',
            });
        }
        members.sort((a, b) => a.full_name.localeCompare(b.full_name));
    }

    return NextResponse.json({ claims: claims || [], members });
}

export async function POST(request: NextRequest) {
    const body = await request.json().catch(() => null);
    if (!body) return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });

    const access = await resolveReimbAccess(request, readOrgId(request, body));
    if (access instanceof NextResponse) return access;

    const title = String(body.title || '').trim();
    const managerId = String(body.manager_id || '').trim();
    const submit = body.submit === true;
    const rawItems: IncomingItem[] = Array.isArray(body.items) ? body.items : [];
    const customColumns = Array.isArray(body.custom_columns) ? body.custom_columns : [];

    if (!title) return NextResponse.json({ error: 'Claim title is required' }, { status: 400 });
    if (!managerId) return NextResponse.json({ error: 'Please assign a manager' }, { status: 400 });
    if (rawItems.length === 0) return NextResponse.json({ error: 'At least one transaction row is required' }, { status: 400 });

    const settings = await getOrgReimbSettings(access.organizationId);
    const items = rawItems.map((it, idx) => {
        const cat = String(it.category || 'Misc').trim() || 'Misc';
        const prop = it.property_name ? String(it.property_name).trim() : null;
        const mapped = resolveCostMapping(cat, prop, settings.cost_mappings);
        return {
            row_order: idx,
            expense_date: String(it.expense_date || '').slice(0, 10),
            category: cat,
            description: String(it.description || '').trim(),
            property_name: prop,
            payment_mode: String(it.payment_mode || 'UPI').trim() || 'UPI',
            amount: Number(it.amount || 0),
            bill_url: it.bill_url ? String(it.bill_url) : null,
            bill_name: it.bill_name ? String(it.bill_name) : null,
            bill_hash: it.bill_hash ? String(it.bill_hash) : null,
            ai_check: it.ai_check && typeof it.ai_check === 'object' ? it.ai_check : null,
            cost_center: it.cost_center ? String(it.cost_center) : mapped.cost_center,
            gl_code: it.gl_code ? String(it.gl_code) : mapped.gl_code,
            custom_fields: it.custom_fields && typeof it.custom_fields === 'object' ? it.custom_fields : {},
        };
    });

    for (let i = 0; i < items.length; i++) {
        const it = items[i];
        if (!/^\d{4}-\d{2}-\d{2}$/.test(it.expense_date)) {
            return NextResponse.json({ error: `Row ${i + 1}: valid date (YYYY-MM-DD) is required` }, { status: 400 });
        }
        if (!it.description) {
            return NextResponse.json({ error: `Row ${i + 1}: description is required` }, { status: 400 });
        }
        if (!Number.isFinite(it.amount) || it.amount <= 0) {
            return NextResponse.json({ error: `Row ${i + 1}: amount must be greater than 0` }, { status: 400 });
        }
        if (submit && settings.bill_required_above > 0 && it.amount >= settings.bill_required_above && !it.bill_url) {
            return NextResponse.json({
                error: `Row ${i + 1}: bill proof is required for expenses >= Rs. ${settings.bill_required_above}`,
            }, { status: 400 });
        }
    }

    const totalClaimed = items.reduce((s, it) => s + it.amount, 0);
    const ym = new Date().toISOString().slice(0, 7).replace('-', '');
    const suffix = Math.random().toString(36).slice(2, 6).toUpperCase();
    const claimNumber = `RMB-${ym}-${suffix}`;

    const { data: claim, error: claimErr } = await supabaseAdmin
        .from('reimbursement_claims')
        .insert({
            organization_id: access.organizationId,
            claim_number: claimNumber,
            title,
            employee_id: access.user.id,
            manager_id: managerId,
            custom_columns: settings.allow_custom_columns ? customColumns : [],
            status: submit ? 'submitted' : 'draft',
            total_claimed: totalClaimed,
            total_approved: 0,
            submitted_at: submit ? new Date().toISOString() : null,
        })
        .select('*')
        .single();

    if (claimErr || !claim) {
        return NextResponse.json({ error: claimErr?.message || 'Failed to create claim' }, { status: 500 });
    }

    const { error: itemsErr } = await supabaseAdmin
        .from('reimbursement_items')
        .insert(
            items.map((it) => ({
                ...it,
                claim_id: claim.id,
                organization_id: access.organizationId,
                status: 'pending',
            })),
        );

    if (itemsErr) {
        await supabaseAdmin.from('reimbursement_claims').delete().eq('id', claim.id);
        return NextResponse.json({ error: itemsErr.message }, { status: 500 });
    }

    if (submit) {
        after(async () => {
            const { data: actor } = await supabaseAdmin.from('users').select('full_name, email').eq('id', access.user.id).maybeSingle();
            await sendReimbOmnichannelNotification({
                organizationId: access.organizationId,
                recipientUserId: managerId,
                event: 'reimb_submitted',
                claimId: claim.id,
                claimNumber,
                claimTitle: title,
                actorName: actor?.full_name || actor?.email || 'Employee',
                itemAmount: totalClaimed,
            });
        });
    }

    return NextResponse.json({ claim }, { status: 201 });
}
