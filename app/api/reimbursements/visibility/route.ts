import { NextRequest, NextResponse } from 'next/server';
import { allRows } from '@/backend/lib/candidates/paged-rows';
import { isPettyCashAccessError, readOrgId, resolvePettyCashAccess } from '@/backend/lib/pettyCash/access';
import { eligibleReimbursementPeople } from '@/backend/lib/reimbursements/people';
import { visibilityTable, visibilityUnavailable } from '@/backend/lib/reimbursements/visibility';
import { supabaseAdmin } from '@/backend/lib/supabase/admin';
import { visibilityRuleSchema, type VisibilityRule } from '@/frontend/lib/reimbursements/visibility';

const fail = (error: string, status: number) => NextResponse.json({ error }, { status });

async function adminAccess(request: NextRequest, body?: Record<string, unknown>) {
    const access = await resolvePettyCashAccess(request, readOrgId(request, body));
    if (isPettyCashAccessError(access)) return access;
    return access.isOrganizationSuperAdmin ? access : fail('Only Org Super Admins can manage claim visibility.', 403);
}

export async function GET(request: NextRequest) {
    const access = await adminAccess(request);
    if (access instanceof NextResponse) return access;
    const org = access.organizationId;
    let rules: VisibilityRule[] = [];
    let available = true;
    try {
        rules = await allRows<VisibilityRule>((from, to) => supabaseAdmin.from(visibilityTable).select('subject_type, subject, scope')
            .eq('organization_id', org).order('subject_type').order('subject').range(from, to));
    } catch (error) {
        if (!visibilityUnavailable((error as { code?: string }).code)) return fail('Could not load claim visibility.', 503);
        available = false;
    }
    const eligible = await eligibleReimbursementPeople(org);
    if (eligible.error) return fail('Could not load organization members.', 503);
    const people = eligible.people ?? [];
    const active = new Set(people.map(person => person.id));
    for (const rule of rules) {
        if (rule.subject_type === 'employee' && !active.has(rule.subject)) {
            people.push({ id: rule.subject, full_name: `Inactive employee (${rule.subject})`, roles: [] });
        }
    }
    const roles = [...new Set([...people.flatMap(person => person.roles), ...rules.filter(rule => rule.subject_type === 'role').map(rule => rule.subject)])].sort();
    return NextResponse.json({ roles, people, rules, available });
}

export async function PUT(request: NextRequest) {
    const body = await request.json().catch(() => null);
    const access = await adminAccess(request, body ?? undefined);
    if (access instanceof NextResponse) return access;
    const parsed = visibilityRuleSchema.safeParse(body);
    if (!parsed.success) return fail('Choose an employee or role and a visibility level.', 400);
    const { subject, subject_type, scope } = parsed.data;
    const key = { organization_id: access.organizationId, subject_type, subject };

    if (scope !== null) {
        const eligible = await eligibleReimbursementPeople(access.organizationId);
        if (eligible.error) return fail('Could not verify organization membership.', 503);
        const allowed = eligible.people?.some(person => subject_type === 'employee' ? person.id === subject : person.roles.includes(subject));
        if (!allowed) {
            const existing = await supabaseAdmin.from(visibilityTable).select('subject').match(key).maybeSingle();
            if (existing.error) return fail('Could not verify the existing claim visibility rule.', 503);
            if (!existing.data) return fail('Choose an active member or role from this organization.', 400);
        }
    }

    const result = scope === null
        ? await supabaseAdmin.from(visibilityTable).delete().match(key)
        : await supabaseAdmin.from(visibilityTable).upsert({ ...key, scope }, { onConflict: 'organization_id,subject_type,subject' });
    if (visibilityUnavailable(result.error?.code)) return fail('Apply the reimbursement claim visibility migration before saving.', 503);
    if (result.error) return fail('Could not save claim visibility.', 500);
    return NextResponse.json({ rule: parsed.data });
}
