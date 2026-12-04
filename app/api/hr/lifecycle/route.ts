import { NextResponse } from 'next/server';
import { resolveCaller, isCallerError, forbidden, orgRolesIn } from '@/backend/lib/auth/callerAccess';
import { supabaseAdmin as db } from '@/backend/lib/supabase/admin';
import {
    LIFECYCLE_ROLES, LIFECYCLE_LEADS, LifecycleError, createCaseInput, updateCaseInput,
    transitionCase, indiaDate, daysBetween, type LifecycleCase, type Onboarding, type Offboarding,
} from '@/backend/lib/hr/lifecycle';
import { headOfDepartment, loadRecruitmentConfig } from '@/backend/lib/candidates/requisitions';
import { needsLifecycleApproval, proposeLifecycleApproval, reviewLifecycleApproval } from '@/backend/lib/hr/lifecycleApprovals';
import { canRunSettlementAction, settlementPermissions, visibleLifecycleCase } from '@/backend/lib/hr/lifecycleAccess';
import { z } from 'zod';

const cases = 'hr_lifecycle_cases';
const employeeFields = 'id, first_name, last_name, employee_code, location, department';
const nameOf = (employee: { first_name: string; last_name: string }) => `${employee.first_name} ${employee.last_name}`.trim();
const phoneKey = (phone: string) => phone.replace(/\D/g, '').replace(/^91(\d{10})$/, '$1');
const collation = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: 'base' }) === 0;

type Handover = {
    offer_id: string; joining_date: string | null; recruitment_offers: { status: string }; snapshot: {
        candidate?: { name?: string; email?: string; phone?: string };
        role?: string; department?: string; location?: string;
    } | null;
};
const handovers = (orgId: string) => db.from('recruitment_handovers')
    .select('offer_id, joining_date, snapshot, recruitment_offers!inner(status)').eq('organization_id', orgId)
    .in('recruitment_offers.status', ['accepted', 'joined']);

function respond(data: unknown, status = 200) {
    return NextResponse.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } });
}

async function access(request: Request) {
    const orgId = new URL(request.url).searchParams.get('orgId');
    if (!z.string().uuid().safeParse(orgId).success || !orgId) return respond({ error: 'Choose an organisation.' }, 400);
    const caller = await resolveCaller(request);
    if (isCallerError(caller)) return caller;
    const roles = orgRolesIn(caller, orgId);
    const hasOrgRole = roles.some(role => role !== 'hr_executive' && (LIFECYCLE_ROLES as readonly string[]).includes(role));
    const isScopedHr = roles.includes('hr_executive') || caller.propertyMemberships.some(membership => membership.organization_id === orgId &&
        (LIFECYCLE_ROLES as readonly string[]).includes(membership.role));
    const isHr = hasOrgRole || isScopedHr;
    const permissions = settlementPermissions(roles);
    const approverOnly = !isHr && !permissions.canReadSettlement;
    if (approverOnly && !roles.some(role => !/tenant|vendor|client/.test(role))) return forbidden('HR lifecycle is restricted to authorised roles.');

    let location: string | null = null;
    if (isHr && !hasOrgRole) {
        const { data, error } = await db.from('employee_profiles').select('location').eq('organization_id', orgId)
            .eq('user_id', caller.userId).or('is_active.eq.true,is_active.is.null').maybeSingle();
        if (error) throw error;
        location = data?.location?.trim() || null;
        if (!location) return forbidden('A location assignment is required for this HR role.');
    }
    return { orgId, actor: caller.userId, by: caller.email || caller.userId, location, isHr, approverOnly, ...permissions,
        isLead: roles.some(role => LIFECYCLE_LEADS.includes(role)) };
}

function failure(error: unknown) {
    if (error instanceof LifecycleError) return respond({ error: error.message }, error.status);
    const dbError = error as { code?: string; message?: string } | null;
    if (dbError?.code === 'P4090') return respond({ error: dbError.message }, 409);
    if (dbError?.code === '23505') return respond({ error: 'An active case already matches this employee or candidate.' }, 409);
    if (['42P01', '42883', 'PGRST202', 'PGRST205'].includes(dbError?.code ?? '')) {
        return respond({ error: 'HR lifecycle storage is awaiting setup by an administrator.' }, 503);
    }
    console.error('[hr/lifecycle]', dbError?.code ?? 'unexpected error');
    return respond({ error: 'Could not save or load HR lifecycle. Try again.' }, 500);
}

export async function GET(request: Request) {
    try {
        const auth = await access(request);
        if (auth instanceof NextResponse) return auth;
        const { orgId, location, isLead } = auth;
        let caseQuery = db.from(cases).select('*').eq('organization_id', orgId);
        let employeeQuery = db.from('employee_profiles').select(employeeFields).eq('organization_id', orgId)
            .or('is_active.eq.true,is_active.is.null');
        if (location) {
            caseQuery = caseQuery.eq('location', location);
            employeeQuery = employeeQuery.eq('location', location);
        }
        if (auth.approverOnly) {
            caseQuery = caseQuery.eq('data->approval->>currentApproverId', auth.actor);
        } else if (!auth.isHr) {
            caseQuery = caseQuery.eq('kind', 'offboarding');
            if (auth.canConfirmPayment) caseQuery = caseQuery.in('stage', ['released', 'paid', 'closed']);
        }
        const [records, staff, offers, assets] = await Promise.all([
            caseQuery.order('created_at', { ascending: false }),
            auth.isHr ? employeeQuery.order('first_name') : { data: [], error: null },
            auth.isHr ? handovers(orgId).order('created_at', { ascending: false }).limit(200).returns<Handover[]>() : { data: [], error: null },
            auth.canManageSettlement ? db.from('assets').select('id, asset_code, name').eq('organization_id', orgId).is('deleted_at', null).order('asset_code').limit(300) : { data: [], error: null },
        ]);
        if (records.error || staff.error || offers.error) throw records.error ?? staff.error ?? offers.error;
        if (auth.approverOnly && !records.data?.length) return forbidden('No HR lifecycle approval is assigned to you.');
        const used = new Set((records.data ?? []).map(record => record.source_offer_id));
        return respond({ isLead, location, viewerId: auth.actor, isHr: auth.isHr, canReadSettlement: auth.canReadSettlement,
            canManageSettlement: auth.canManageSettlement, canConfirmPayment: auth.canConfirmPayment, canSetSettlementDeadline: auth.canSetSettlementDeadline,
            assets: assets.data ?? [],
            cases: (records.data ?? []).map(record => visibleLifecycleCase(record as LifecycleCase, auth)), employees: (staff.data ?? []).map(employee => ({
            id: employee.id, name: nameOf(employee), code: employee.employee_code,
        })), offers: (offers.data ?? []).filter(row => !used.has(row.offer_id) && (!location || collation(row.snapshot?.location ?? '', location)))
            .map(({ offer_id, joining_date, snapshot }) => ({ id: offer_id, plannedDate: joining_date, personName: snapshot?.candidate?.name,
                email: snapshot?.candidate?.email, phone: snapshot?.candidate?.phone, jobTitle: snapshot?.role,
                department: snapshot?.department, location: snapshot?.location })) });
    } catch (error) { return failure(error); }
}

export async function POST(request: Request) {
    try {
        const auth = await access(request);
        if (auth instanceof NextResponse) return auth;
        if (!auth.isHr) return forbidden('Only HR can start cases.');
        const parsed = createCaseInput.safeParse(await request.json().catch(() => null));
        if (!parsed.success) return respond({ error: 'Check the required case details.', fields: parsed.error.flatten().fieldErrors }, 400);
        const entry = parsed.data;
        const now = new Date();
        const today = indiaDate(now);
        const base = { organization_id: auth.orgId, kind: entry.kind, history: [{ action: 'Case opened', by: auth.by, at: now.toISOString() }] };
        let record;
        if (entry.kind === 'onboarding') {
            if (entry.dateOfBirth && entry.dateOfBirth >= today) throw new LifecycleError('Enter a date of birth before today.', 400);
            if (auth.location && !collation(entry.location, auth.location)) return forbidden('This case is outside your HR location.');
            const phone = phoneKey(entry.phone);
            const [profiles, offered] = await Promise.all([
                db.from('employee_profiles').select('id, email, phone, is_active').eq('organization_id', auth.orgId),
                entry.offerId ? handovers(auth.orgId).eq('offer_id', entry.offerId).maybeSingle<Handover>() : null,
            ]);
            if (profiles.error || offered?.error) throw profiles.error ?? offered?.error;
            if (entry.offerId && !offered?.data) throw new LifecycleError('This accepted Recruitment handover is no longer available.');
            const source = offered?.data;
            if (source && auth.location && !collation(source.snapshot?.location ?? '', auth.location)) return forbidden('This offer is outside your HR location.');
            if (source && source.joining_date !== entry.plannedDate) throw new LifecycleError('Use the accepted offer date. The case can be rescheduled after creation.');
            if (entry.managerId && !profiles.data?.some(employee => employee.id === entry.managerId && employee.is_active !== false)) {
                throw new LifecycleError('Choose an active reporting manager in this organisation.', 400);
            }
            const matches = (profiles.data ?? []).filter(employee => (employee.phone && phoneKey(employee.phone) === phone) || employee.email?.toLowerCase() === entry.email);
            if (matches.some(employee => employee.is_active !== false)) throw new LifecycleError('An active Employee Directory record matches this candidate.');
            if (matches.length && (!auth.isLead || !entry.rehireReason)) throw new LifecycleError('A former employee matches this candidate. An HR lead must provide a rehire reason.');
            const data: Onboarding = { email: entry.email, phone, dateOfBirth: entry.dateOfBirth, jobTitle: entry.jobTitle, department: entry.department,
                managerId: entry.managerId, previousEmployeeId: matches[0]?.id, employmentType: entry.employmentType,
                plannedDate: entry.plannedDate, documents: {}, tasks: {} };
            record = { ...base, person_name: source?.snapshot?.candidate?.name?.trim() || entry.personName,
                location: auth.location ?? entry.location, stage: 'prejoining', source_offer_id: entry.offerId, data,
                history: [{ ...base.history[0], detail: matches.length ? `Rehire approved · ${entry.rehireReason}` : undefined }] };
        } else {
            let employeeQuery = db.from('employee_profiles').select(employeeFields).eq('id', entry.employeeId).eq('organization_id', auth.orgId)
                .or('is_active.eq.true,is_active.is.null');
            if (auth.location) employeeQuery = employeeQuery.eq('location', auth.location);
            const { data: employee, error } = await employeeQuery.maybeSingle();
            if (error) throw error;
            if (!employee) throw new LifecycleError('Choose an active employee in your HR scope.', 404);
            if (entry.exitType === 'Abandonment') {
                if (!auth.isLead) return forbidden('An HR lead must record abandonment.');
                const evidence = entry.contactAttempts ?? [];
                const absence = entry.absenceSince;
                if (!absence || daysBetween(absence, today) < 7 || new Set(evidence).size < 3 || evidence.some(day => day < absence || day > today)) {
                    throw new LifecycleError('Record seven days of absence and three dated contact attempts before declaring abandonment.', 400);
                }
            }
            const data: Offboarding = { employeeCode: employee.employee_code, exitType: entry.exitType, reason: entry.reason,
                requestedDate: entry.requestedDate, department: employee.department ?? undefined, absenceSince: entry.absenceSince, contactAttempts: entry.contactAttempts,
                clearance: {}, tasks: {} };
            record = { ...base, person_name: nameOf(employee), location: employee.location ?? '', stage: 'notice', employee_id: employee.id, data };
        }
        const { data, error } = await db.from(cases).insert(record).select().single();
        if (error) throw error;
        return respond({ case: visibleLifecycleCase(data as LifecycleCase, auth) }, 201);
    } catch (error) { return failure(error); }
}

export async function PATCH(request: Request) {
    try {
        const auth = await access(request);
        if (auth instanceof NextResponse) return auth;
        const parsed = updateCaseInput.safeParse(await request.json().catch(() => null));
        if (!parsed.success) return respond({ error: 'Check the required action details.' }, 400);
        const { id, version, command } = parsed.data;
        if ((!auth.isHr && command.action !== 'paid' && command.action !== 'review_approval') || !canRunSettlementAction(command.action, auth)) {
            return forbidden('Your role cannot perform this lifecycle action.');
        }
        let query = db.from(cases).select('*').eq('organization_id', auth.orgId).eq('id', id);
        if (auth.location) query = query.eq('location', auth.location);
        const { data: current, error: readError } = await query.maybeSingle<LifecycleCase>();
        if (readError) throw readError;
        const assigned = current?.data.approval?.currentApproverId === auth.actor;
        if (!current || (!auth.isHr && !assigned && (!auth.canConfirmPayment || current.kind !== 'offboarding' || !['released', 'paid', 'closed'].includes(current.stage)))) {
            throw new LifecycleError('Case not found.', 404);
        }
        if (version !== current.version) throw new LifecycleError('The case changed. Refresh and try again.');
        if (current.data.approval?.status === 'pending' && command.action !== 'review_approval') {
            throw new LifecycleError('Wait for the pending approval before updating this case.');
        }
        let assetTitle: string | undefined;
        if (command.action === 'asset_recovery') {
            const { data: asset, error } = await db.from('assets').select('name, asset_code').eq('organization_id', auth.orgId)
                .eq('id', command.assetId).is('deleted_at', null).maybeSingle();
            if (error) throw error;
            if (!asset) throw new LifecycleError('Choose an asset from this organisation.', 404);
            assetTitle = `${asset.asset_code} · ${asset.name}`;
        }
        const assignee = command.action === 'assign_buddy' ? command.employeeId : command.action === 'handover_item' ? command.receiverId :
            command.action === 'schedule_onboarding' || command.action === 'plan_clearance' ? command.ownerId : null;
        if (assignee) {
            const { data: employee, error } = await db.from('employee_profiles').select('location, department, user_id')
                .eq('organization_id', auth.orgId).eq('id', assignee).or('is_active.eq.true,is_active.is.null').maybeSingle();
            if (error) throw error;
            if (!employee) throw new LifecycleError('Choose an active employee from this organisation.', 400);
            if (command.action === 'assign_buddy' && current.kind === 'onboarding' &&
                !(collation(employee.location ?? '', current.location) || collation(employee.department ?? '', current.data.department))) {
                throw new LifecycleError('Choose a buddy in the same department or location.', 400);
            }
            if ((command.action === 'schedule_onboarding' || command.action === 'plan_clearance') && !employee.user_id) {
                throw new LifecycleError('Choose an owner with an active app profile.', 400);
            }
        }
        const now = new Date();
        const today = indiaDate(now);
        let next;
        if (command.action === 'review_approval') {
            next = reviewLifecycleApproval(current, command, auth.actor, today);
        } else if (needsLifecycleApproval(current, command)) {
            const [config, members] = await Promise.all([
                loadRecruitmentConfig(db, auth.orgId),
                db.from('organization_memberships').select('user_id, role').eq('organization_id', auth.orgId).or('is_active.eq.true,is_active.is.null'),
            ]);
            if (members.error) throw members.error;
            const internal = new Set((members.data ?? []).filter(member => !/tenant|vendor|client/.test(member.role)).map(member => member.user_id));
            const eligible = (userId: string | null) => userId && internal.has(userId) ? userId : null;
            const data = proposeLifecycleApproval(current, command, auth.actor, {
                hod: eligible(headOfDepartment(config, current.data.department)),
                hrHeads: [eligible(config.hrHead.userId), eligible(config.hrHead.backupUserId)],
                directors: [eligible(config.director.userId), eligible(config.director.backupUserId)],
            }, today);
            next = { stage: current.stage, data, detail: command.action, employee: null, action: 'requested_approval' };
        } else {
            next = { ...transitionCase(current, command, auth.isLead, today, assetTitle), action: command.action };
        }
        const { data, error } = await db.rpc('hr_update_lifecycle_case', {
            p_org: auth.orgId, p_id: id, p_version: version, p_stage: next.stage, p_data: next.data,
            p_entry: { action: next.action, detail: next.action === 'reschedule' ? next.detail?.slice(0, 1000) : next.detail, by: auth.by, at: now.toISOString() },
            p_actor: auth.actor, p_employee_action: next.employee,
        });
        if (error) throw error;
        return respond({ case: visibleLifecycleCase(data as LifecycleCase, auth) });
    } catch (error) { return failure(error); }
}
