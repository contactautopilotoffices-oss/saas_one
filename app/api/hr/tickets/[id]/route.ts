import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { NotificationService } from '@/backend/services/NotificationService';
import { getAllConfiguredAssigneeIds, getLevelAssigneeIds, getLevelAssigneeCandidates, getTicketPropertyId } from '@/backend/lib/hr/levelAssignees';
import { resolveCaller, isCallerError, forbidden } from '@/backend/lib/auth/callerAccess';
import { inTicketOrg, mayActOnHrTicket } from '@/backend/lib/auth/hrTicketAccess';

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY!;
const supabaseAdmin = createClient(supabaseUrl, supabaseServiceKey);

// Per-level owner types used when a flow has no saved flow_levels (mirrors escalation-config defaults)
const DEFAULT_LEVEL_OWNER_TYPES: Record<string, string[]> = {
    grievance: ['reporting_manager', 'hr', 'hr_head', 'director'],
    hr_query: ['hr', 'hr_head', 'hr_head', 'director'],
    confidential_feedback: ['director', 'super_admin'],
    anonymous_feedback: ['director', 'director']
};

// Resolves the user who owns an escalation level by its owner type — same mapping the ticket detail stepper displays
async function resolveOwnerTypeUserId(ownerType: string | undefined, ticket: any): Promise<string | null> {
    if (ownerType === 'reporting_manager') {
        return ticket.manager_user_id || ticket.employee_snapshot?.manager_user_id || null;
    }

    const firstAuthority = async (flag: 'is_hr_manager_authority' | 'is_hr_authority' | 'is_director_authority') => {
        let q = supabaseAdmin
            .from('employee_profiles')
            .select('user_id')
            .eq(flag, true)
            .not('user_id', 'is', null);
        if (ticket.organization_id) {
            q = q.or(`organization_id.eq.${ticket.organization_id},organization_id.is.null`);
        }
        const { data } = await q.limit(1);
        return data?.[0]?.user_id || null;
    };

    if (ownerType === 'hr') {
        return (await firstAuthority('is_hr_manager_authority')) || (await firstAuthority('is_hr_authority'));
    }
    if (ownerType === 'hr_head') {
        return firstAuthority('is_hr_authority');
    }
    if (ownerType === 'director' || ownerType === 'super_admin') {
        return firstAuthority('is_director_authority');
    }
    // 'custom' levels have no role fallback — they route only to their Admin Config step assignees
    return null;
}

/** GET /api/hr/tickets/{id} One HR ticket with its comments and history, if the signed-in caller may open it. Anonymous tickets stay anonymous. */
export async function GET(
    request: Request,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const { id } = await params;
        const caller = await resolveCaller(request);
        if (isCallerError(caller)) return caller;
        const { data: ticket, error } = await supabaseAdmin
            .from('hr_tickets')
            .select(`
                *,
                category:hr_ticket_categories(*),
                raised_by:users!raised_by_user_id(id, email, full_name, phone, user_photo_url),
                assigned_to:users!assigned_to_user_id(id, email, full_name, phone, user_photo_url),
                resolved_by:users!resolved_by_user_id(id, email, full_name, phone, user_photo_url),
                comments:hr_ticket_comments(
                    *,
                    sender:users!sender_user_id(id, full_name, email, user_photo_url)
                ),
                audit_logs:hr_ticket_audit_logs(
                    *,
                    actor:users!actor_user_id(id, email, full_name, phone, user_photo_url)
                )
            `)
            .eq('id', id)
            .order('created_at', { ascending: false, foreignTable: 'audit_logs' })
            .single();

        if (error || !ticket) {
            return NextResponse.json({ success: false, error: 'Ticket not found' }, { status: 404 });
        }
        if (!(await inTicketOrg(caller, ticket))) return forbidden('Forbidden: no access to this HR ticket');

        // The signed-in caller, never a ?userId= from the URL.
        const reqUserId: string | null = caller.userId;
        const orgSuperAdminRoles = ['org_super_admin', 'master_admin', 'super_admin'];
        const hrRoles = ['hr', 'hr_head', 'hr_manager', 'hr_ops'];

        let isSuperAdmin = false;
        let isHrRole = false;
        let myProfile: any = null;

        if (reqUserId) {
            // Fetch caller profile and org memberships concurrently for authentic authorization from DB
            const [profileRes, memsRes] = await Promise.all([
                supabaseAdmin
                    .from('employee_profiles')
                    .select('id, user_id, employee_code, first_name, last_name, email, reporting_manager_id, reporting_manager_code, is_hr_authority, is_hr_manager_authority, is_director_authority, designation, department, location')
                    .eq('user_id', reqUserId)
                    .maybeSingle(),
                supabaseAdmin
                    .from('organization_memberships')
                    .select('role')
                    .eq('user_id', reqUserId)
                    .or(`organization_id.eq.${ticket.organization_id},organization_id.is.null`)
            ]);

            myProfile = profileRes.data;
            const mems = memsRes.data || [];

            if (mems.some((m: any) => orgSuperAdminRoles.includes((m.role || '').toLowerCase().trim()))) {
                isSuperAdmin = true;
            }
            if (!isSuperAdmin && mems.some((m: any) => hrRoles.includes((m.role || '').toLowerCase().trim()))) {
                isHrRole = true;
            }
            if (!isSuperAdmin && !isHrRole && myProfile) {
                if (myProfile.is_hr_authority || myProfile.is_hr_manager_authority) {
                    isHrRole = true;
                }
            }
        }

        const isConfidential = Boolean(ticket.is_confidential) || ticket.ticket_type === 'confidential_feedback' || ticket.ticket_type === 'confidential';
        const isAnon = Boolean(ticket.is_anonymous) || ticket.ticket_type === 'anonymous_feedback';
        const isConfOrAnon = isConfidential || isAnon;

        const isSubmitter = Boolean(
            reqUserId && (
                ticket.raised_by_user_id === reqUserId ||
                (myProfile?.id && ticket.raised_by_user_id === myProfile.id)
            )
        );

        const isAssigned = Boolean(
            reqUserId && (
                ticket.assigned_to_user_id === reqUserId || 
                (myProfile?.id && ticket.assigned_to_user_id === myProfile.id) ||
                (Array.isArray(ticket.assigned_history) && (
                    ticket.assigned_history.includes(reqUserId) || 
                    (myProfile?.id && ticket.assigned_history.includes(myProfile.id))
                ) && (!isConfOrAnon || (reqUserId !== ticket.manager_user_id && reqUserId !== ticket.employee_snapshot?.manager_user_id)))
            )
        );

        let isDesignatedAdminConfigAssignee = false;
        try {
            const { data: orgSettings } = await supabaseAdmin
                .from('organization_settings')
                .select('hr_escalation_config, notification_matrix')
                .eq('organization_id', ticket.organization_id)
                .maybeSingle();

            const configObj = orgSettings?.notification_matrix?.hr_escalation_config || orgSettings?.hr_escalation_config || {};
            const tType = ticket.ticket_type || ticket.category?.ticket_type || '';
            // Anyone configured in this ticket type's chain (default people or any property rule) can open it
            const configAssigneesForType = getAllConfiguredAssigneeIds(configObj, tType);
            if (reqUserId && (configAssigneesForType.has(reqUserId) || (myProfile?.id && configAssigneesForType.has(myProfile.id)))) {
                isDesignatedAdminConfigAssignee = true;
            }
        } catch (e) {
            console.warn('Could not read escalation config for ticket authorization:', e);
        }

        // Manager check for grievance tickets (reporting chain)
        const myFullName = myProfile ? `${myProfile.first_name || ''} ${myProfile.last_name || ''}`.trim() : '';
        const isManager = Boolean(
            reqUserId && !isConfOrAnon && (
                ticket.manager_user_id === reqUserId ||
                (myProfile?.id && ticket.manager_user_id === myProfile.id) ||
                ticket.employee_snapshot?.manager_user_id === reqUserId ||
                (myProfile?.id && ticket.employee_snapshot?.manager_user_id === myProfile.id) ||
                (myProfile?.employee_code && ticket.employee_snapshot?.manager_code === myProfile.employee_code) ||
                (myFullName && ticket.employee_snapshot?.manager_name && ticket.employee_snapshot.manager_name.toLowerCase() === myFullName.toLowerCase())
            )
        );

        // Security check across ALL ticket types:
        if (isAnon) {
            // Anonymous feedback tickets are strictly accessible to Org Super Admin, the assigned handler, designated Admin Config assignees, or the submitter
            if (!isSuperAdmin && !isAssigned && !isSubmitter && !isDesignatedAdminConfigAssignee) {
                return NextResponse.json({ success: false, error: 'Anonymous feedback tickets are restricted to Org Super Admin, assigned users, and the submitter.' }, { status: 403 });
            }
            if (!isSubmitter) {
                ticket.raised_by_user_id = null;
                ticket.raised_by = { id: null, email: 'anonymous@hidden.local', full_name: 'Anonymous Employee' };
                ticket.employee_snapshot = {
                    name: 'Anonymous Employee',
                    department: 'Confidential',
                    location: 'Hidden',
                    manager_name: 'Hidden',
                    reporting_manager_name: 'Hidden',
                    code: 'Hidden'
                };
            }
        } else if (isConfidential) {
            // Confidential tickets are strictly restricted to Org Super Admin, the explicitly assigned user, designated Admin Config assignees, or the submitter. NEVER reporting manager.
            if (!isSuperAdmin && !isAssigned && !isSubmitter && !isDesignatedAdminConfigAssignee) {
                return NextResponse.json({ success: false, error: 'Confidential tickets are not accessible to unauthorized roles and are restricted to Org Super Admin, Director, and assigned users.' }, { status: 403 });
            }
        } else if (ticket.ticket_type === 'grievance') {
            // Grievance tickets: restricted to Org Super Admin, HR, explicitly assigned user, reporting manager, designated Admin Config assignees, or the submitter
            if (!isSuperAdmin && !isHrRole && !isAssigned && !isSubmitter && !isManager && !isDesignatedAdminConfigAssignee) {
                return NextResponse.json({ success: false, error: 'You are not authorized to view this grievance ticket.' }, { status: 403 });
            }
        } else {
            // Standard HR queries / requests / onboarding: restricted to Org Super Admin, HR, assigned user, designated Admin Config assignees, or the submitter
            if (!isSuperAdmin && !isHrRole && !isAssigned && !isSubmitter && !isDesignatedAdminConfigAssignee) {
                return NextResponse.json({ success: false, error: 'You are not authorized to view this ticket.' }, { status: 403 });
            }
        }

        // Resolve past level assignees from audit logs & assigned_history so historical steps show the actual handlers
        const pastLevelAssigneeIds: Record<number, string> = {};
        const createdLog = (ticket.audit_logs || []).find((l: any) => l.action === 'CREATED');
        if (createdLog?.new_values?.assigned_to) {
            pastLevelAssigneeIds[1] = createdLog.new_values.assigned_to;
        } else if (Array.isArray(ticket.assigned_history) && ticket.assigned_history.length > 0) {
            pastLevelAssigneeIds[1] = ticket.assigned_history[0];
        }

        for (const log of (ticket.audit_logs || [])) {
            const act = (log.action || '').toUpperCase();
            if (act.includes('ESCALAT')) {
                const lvl = Number(log.new_values?.level || log.new_values?.current_level || act.match(/L(\d+)/)?.[1]);
                const assignedId = log.new_values?.assigned_to || log.new_values?.assigned_to_user_id;
                if (lvl && assignedId) {
                    pastLevelAssigneeIds[lvl] = assignedId;
                }
                const oldLvl = Number(log.old_values?.level || log.old_values?.current_level);
                const oldAssigned = log.old_values?.assigned_to || log.old_values?.assigned_to_user_id;
                if (oldLvl && oldAssigned && !pastLevelAssigneeIds[oldLvl]) {
                    pastLevelAssigneeIds[oldLvl] = oldAssigned;
                }
            }
        }

        if (ticket.current_level && ticket.assigned_to_user_id) {
            pastLevelAssigneeIds[ticket.current_level] = ticket.assigned_to_user_id;
        }

        const historyUserMap = new Map<string, string>();
        const neededUserIds = Array.from(new Set(Object.values(pastLevelAssigneeIds).filter(Boolean)));
        if (neededUserIds.length > 0) {
            try {
                const { data: histUsers } = await supabaseAdmin
                    .from('users')
                    .select('id, full_name, email')
                    .in('id', neededUserIds);
                (histUsers || []).forEach(u => {
                    historyUserMap.set(u.id, u.full_name || u.email || 'Handler');
                });
            } catch (err) {
                console.warn('Error fetching history users for escalation flow:', err);
            }
        }

        // Resolve names for each escalation level authority
        let l1Name = 'L1 Manager';
        if (ticket.current_level === 1 && ticket.assigned_to) {
            l1Name = ticket.assigned_to.full_name || ticket.assigned_to.email || l1Name;
        } else if (pastLevelAssigneeIds[1] && historyUserMap.has(pastLevelAssigneeIds[1])) {
            l1Name = historyUserMap.get(pastLevelAssigneeIds[1])!;
        }
        let l2Name = 'HR Ops';
        let l3Name = 'HR Head';
        let l4Name = 'Director';

        try {
            if (ticket.raised_by_user_id) {
                const { data: emp } = await supabaseAdmin
                    .from('employee_profiles')
                    .select('employee_code, reporting_manager_code, reporting_manager_id, reporting_manager:users!reporting_manager_id(full_name, email)')
                    .eq('user_id', ticket.raised_by_user_id)
                    .maybeSingle();
                if (emp?.reporting_manager) {
                    l1Name = (emp.reporting_manager as any).full_name || (emp.reporting_manager as any).email || l1Name;
                }
                if (ticket.employee_snapshot && !ticket.is_anonymous) {
                    if (!ticket.employee_snapshot.code && emp?.employee_code) {
                        ticket.employee_snapshot.code = emp.employee_code;
                    }
                    if (!ticket.employee_snapshot.manager_name || ticket.employee_snapshot.manager_name === 'N/A') {
                        ticket.employee_snapshot.manager_name = (emp?.reporting_manager as any)?.full_name || (emp?.reporting_manager as any)?.email || emp?.reporting_manager_code || 'N/A';
                    }
                }
            }

            try {
                const [hrMgrsRes, hrHeadsRes, dirsRes] = await Promise.all([
                    supabaseAdmin
                        .from('employee_profiles')
                        .select('user:users!employee_profiles_user_id_fkey(full_name, email), designation')
                        .or('designation.eq.Designated HR Manager,is_hr_manager_authority.eq.true')
                        .limit(1),
                    supabaseAdmin
                        .from('employee_profiles')
                        .select('user:users!employee_profiles_user_id_fkey(full_name, email)')
                        .eq('is_hr_authority', true)
                        .limit(1),
                    supabaseAdmin
                        .from('employee_profiles')
                        .select('user:users!employee_profiles_user_id_fkey(full_name, email)')
                        .eq('is_director_authority', true)
                        .limit(1)
                ]);

                let hrMgrUser = hrMgrsRes?.data?.[0]?.user as any;
                if (!hrMgrUser) {
                    const { data: fallbackMgrs } = await supabaseAdmin
                        .from('employee_profiles')
                        .select('user:users!employee_profiles_user_id_fkey(full_name, email)')
                        .eq('designation', 'Designated HR Manager')
                        .limit(1);
                    hrMgrUser = fallbackMgrs?.[0]?.user as any;
                }
                if (hrMgrUser) {
                    l2Name = hrMgrUser.full_name || hrMgrUser.email || l2Name;
                }

                const hrHeadUser = hrHeadsRes?.data?.[0]?.user as any;
                if (hrHeadUser) {
                    l3Name = hrHeadUser.full_name || hrHeadUser.email || l3Name;
                }

                const dirUser = dirsRes?.data?.[0]?.user as any;
                if (dirUser) {
                    l4Name = dirUser.full_name || dirUser.email || l4Name;
                }
            } catch (e) {
                console.warn('Error resolving level owners:', e);
            }
        } catch (e) {
            console.error('Error resolving level owners:', e);
        }

        if (ticket.current_level === 1 && ticket.assigned_to) l1Name = ticket.assigned_to.full_name || ticket.assigned_to.email || l1Name;
        if (ticket.current_level === 2 && ticket.assigned_to) l2Name = ticket.assigned_to.full_name || ticket.assigned_to.email || l2Name;
        if (ticket.current_level === 3 && ticket.assigned_to) l3Name = ticket.assigned_to.full_name || ticket.assigned_to.email || l3Name;
        if (ticket.current_level === 4 && ticket.assigned_to) l4Name = ticket.assigned_to.full_name || ticket.assigned_to.email || l4Name;

        ticket.level_owners = {
            l1: l1Name,
            l2: l2Name,
            l3: l3Name,
            l4: l4Name
        };

        // Build dynamic escalation flow array for any category/ticket type level count
        let escalationConfig: any = {};
        let flowLevelsConfig: any = {};
        let manualEscalationConfig: any = {};
        try {
            const effectiveOrgId = ticket.organization_id || '211e1330-ad83-446d-941f-dcea48396798';
            let orgSettingsQuery = supabaseAdmin
                .from('organization_settings')
                .select('hr_escalation_config, notification_matrix');

            if (effectiveOrgId) {
                orgSettingsQuery = orgSettingsQuery.eq('organization_id', effectiveOrgId);
            }

            const { data: orgSettings } = await orgSettingsQuery
                .limit(1)
                .maybeSingle();

            const configObj = orgSettings?.notification_matrix?.hr_escalation_config || orgSettings?.hr_escalation_config || {};
            escalationConfig = configObj;
            flowLevelsConfig = configObj.flow_levels || {};
            manualEscalationConfig = configObj.manual_escalation || {};
        } catch (e) {
            console.warn('Could not read hr_escalation_config in GET ticket detail:', e);
        }

        const defaultFlowCounts: Record<string, number> = {
            grievance: 4,
            hr_query: 4,
            confidential_feedback: 2,
            anonymous_feedback: 2
        };
        const tType = ticket.ticket_type || ticket.category?.ticket_type || 'grievance';
        const customFlowLevels = (flowLevelsConfig && Array.isArray(flowLevelsConfig[tType]) && flowLevelsConfig[tType].length > 0)
            ? flowLevelsConfig[tType]
            : (flowLevelsConfig && Array.isArray(flowLevelsConfig['grievance']) && tType === 'grievance')
                ? flowLevelsConfig['grievance']
                : [];
        const totalLevelsCount = customFlowLevels.length > 0 ? customFlowLevels.length : (defaultFlowCounts[tType] || 4);

        const escalationFlow: Array<{ level: number; label: string; assignee: string }> = [];
        for (let i = 1; i <= totalLevelsCount; i++) {
            let assigneeName = '';
            // A. If this is the active level currently being handled:
            if (i === ticket.current_level && ticket.assigned_to?.full_name) {
                assigneeName = ticket.assigned_to.full_name;
            }

            // B. If this is a past completed level, retrieve the actual handler from audit history:
            if (!assigneeName && i < ticket.current_level) {
                const pastUid = pastLevelAssigneeIds[i];
                if (pastUid && historyUserMap.has(pastUid)) {
                    assigneeName = historyUserMap.get(pastUid)!;
                }
            }

            // C. Dynamic check: Are specific user(s) assigned in Admin Config for this level?
            const stepAssignees = getLevelAssigneeIds(escalationConfig, tType, i, getTicketPropertyId(ticket));
            if (!assigneeName && Array.isArray(stepAssignees) && stepAssignees.length > 0) {
                const filterOr = stepAssignees.map((id: string) => `id.eq.${id},user_id.eq.${id}`).join(',');
                const { data: targetProfs } = await supabaseAdmin
                    .from('employee_profiles')
                    .select('user:users!employee_profiles_user_id_fkey(full_name, email), first_name, last_name')
                    .or(filterOr);
                
                if (targetProfs && targetProfs.length > 0) {
                    const uniqueNames = Array.from(new Set(targetProfs.map(tp => {
                        return (tp.user as any)?.full_name || (tp.user as any)?.email || `${tp.first_name || ''} ${tp.last_name || ''}`.trim();
                    }).filter(Boolean)));
                    if (uniqueNames.length > 0) {
                        assigneeName = uniqueNames.join(' & ');
                    }
                }
            }

            // D. If not explicitly assigned, check the designated ownerType from Admin Config / default role
            if (!assigneeName) {
                const currentLevelMeta = (customFlowLevels || []).find((l: any) => l.level === i);
                const ownerType = currentLevelMeta?.ownerType;

                if (ownerType === 'reporting_manager' || i === 1) {
                    assigneeName = l1Name;
                } else if (ownerType === 'hr' || (!ownerType && i === 2)) {
                    assigneeName = l2Name;
                } else if (ownerType === 'hr_head' || (!ownerType && i === 3)) {
                    assigneeName = l3Name;
                } else if (ownerType === 'director' || ownerType === 'super_admin' || (!ownerType && i === 4)) {
                    assigneeName = l4Name;
                } else {
                    assigneeName = `Level ${i} Authority`;
                }
            }

            // E. Fallback to ticket.assigned_to ONLY if this is the active current level
            if (!assigneeName && ticket.current_level === i && ticket.assigned_to?.full_name) {
                assigneeName = ticket.assigned_to.full_name;
            }

            escalationFlow.push({
                level: i,
                label: `Level ${i}`,
                assignee: assigneeName || `Level ${i}`
            });
        }

        ticket.escalation_flow = escalationFlow;
        ticket.max_level = totalLevelsCount;
        // A TAT only means something while a further level exists to escalate into.
        // Flows configured with a single level (e.g. confidential / anonymous feedback) never escalate.
        ticket.has_next_level = (ticket.current_level || 1) < totalLevelsCount;
        // Admin Config toggle: lets the current handler escalate this ticket type before TAT expires
        const normEscType = tType.includes('query') ? 'hr_query' : tType.includes('grievance') ? 'grievance' : tType;
        ticket.manual_escalation_enabled = Boolean(
            manualEscalationConfig?.[normEscType] === true ||
            manualEscalationConfig?.[tType] === true ||
            (normEscType === 'grievance' && manualEscalationConfig?.grievance === true) ||
            (normEscType === 'hr_query' && manualEscalationConfig?.hr_query === true)
        );
        ticket.level_owners = {
            l1: escalationFlow[0]?.assignee || l1Name,
            l2: escalationFlow[1]?.assignee || l2Name,
            l3: escalationFlow[2]?.assignee || l3Name,
            l4: escalationFlow[3]?.assignee || l4Name
        };

        // Enrich assigned_to_details with complete location, app_role, employee_role, photo_url
        if (ticket.assigned_to_user_id) {
            try {
                // Match the handler's employee_profiles row on user_id OR email, and take the first row rather
                // than maybeSingle(): handlers with an unlinked (user_id NULL) or duplicated profile row used to
                // fall through to 'N/A' for their employee code, location and department.
                const handlerEmail = (ticket.assigned_to?.email || '').toLowerCase().trim();
                const profileFilter = handlerEmail
                    ? `user_id.eq.${ticket.assigned_to_user_id},email.ilike.${handlerEmail}`
                    : `user_id.eq.${ticket.assigned_to_user_id}`;

                const [assignedProfileRes, assignedMemRes, userRecordRes] = await Promise.all([
                    supabaseAdmin
                        .from('employee_profiles')
                        .select('employee_code, first_name, last_name, designation, department, location, phone, email, user_id, is_hr_authority, is_hr_manager_authority, is_director_authority')
                        .or(profileFilter)
                        .limit(5),
                    supabaseAdmin
                        .from('organization_memberships')
                        .select('role')
                        .eq('user_id', ticket.assigned_to_user_id)
                        .limit(1),
                    supabaseAdmin
                        .from('users')
                        .select('user_photo_url') // users has no role column; selecting it failed the whole read (and lost the photo)
                        .eq('id', ticket.assigned_to_user_id)
                        .maybeSingle()
                ]);

                const profileRows = assignedProfileRes.data || [];
                // Prefer the row actually linked to this user, else the one matched by email
                const assignedProfile = profileRows.find((r: any) => r.user_id === ticket.assigned_to_user_id)
                    || profileRows.find((r: any) => (r.email || '').toLowerCase().trim() === handlerEmail)
                    || profileRows[0]
                    || null;
                const assignedMem = (assignedMemRes.data || [])[0] || null;
                const userRecord = userRecordRes.data;

                const photoUrl = (userRecord as any)?.user_photo_url || null;
                const appRole = assignedMem?.role || (assignedProfile?.is_director_authority ? 'Director' : assignedProfile?.is_hr_authority ? 'HR Head' : assignedProfile?.is_hr_manager_authority ? 'HR Manager' : 'Staff');

                // Resolve handler location independently from employee profile or property
                let handlerLocation = assignedProfile?.location;
                if (!handlerLocation || handlerLocation.toLowerCase() === 'hidden') {
                    const { data: propMem } = await supabaseAdmin
                        .from('property_memberships')
                        .select('property:properties(name, city)')
                        .eq('user_id', ticket.assigned_to_user_id)
                        .limit(1)
                        .maybeSingle();
                    if (propMem?.property) {
                        const p = propMem.property as any;
                        handlerLocation = p.name ? `${p.name}${p.city ? ` (${p.city})` : ''}` : p.city;
                    }
                }
                if (!handlerLocation || handlerLocation.toLowerCase() === 'hidden') {
                    handlerLocation = 'Head Office';
                }

                const handlerEmpCode = assignedProfile?.employee_code || 'N/A';

                ticket.assigned_to_details = {
                    id: ticket.assigned_to_user_id,
                    full_name: ticket.assigned_to?.full_name || `${assignedProfile?.first_name || ''} ${assignedProfile?.last_name || ''}`.trim() || 'Assigned User',
                    email: ticket.assigned_to?.email || assignedProfile?.email || '',
                    phone: ticket.assigned_to?.phone || assignedProfile?.phone || '',
                    photo_url: photoUrl,
                    avatar_url: photoUrl,
                    location: handlerLocation,
                    department: assignedProfile?.department || 'Operations',
                    designation: assignedProfile?.designation || (assignedProfile as any)?.job_title || 'Level Owner',
                    employee_role: assignedProfile?.designation || 'Level Owner',
                    app_role: appRole,
                    employee_code: handlerEmpCode
                };
            } catch (e) {
                console.warn('Error fetching assigned user details:', e);
            }
        }

        // Every user configured at the ticket's CURRENT level in HR Admin Config is a co-owner of it.
        // hr_tickets.assigned_to_user_id can only hold the primary handler, so the full roster is resolved
        // here and returned as assigned_level_users for the detail view to render.
        try {
            const curLevelAssignees = getLevelAssigneeIds(escalationConfig, tType, ticket.current_level || 1, getTicketPropertyId(ticket));

            const levelUsers: any[] = [];
            if (Array.isArray(curLevelAssignees) && curLevelAssignees.length > 0) {
                const filterOr = curLevelAssignees.map((cid: string) => `id.eq.${cid},user_id.eq.${cid}`).join(',');
                const { data: levelProfiles } = await supabaseAdmin
                    .from('employee_profiles')
                    .select('id, user_id, employee_code, first_name, last_name, email, phone, department, designation, location, user:users!employee_profiles_user_id_fkey(full_name, email, user_photo_url)')
                    .or(filterOr);

                (levelProfiles || []).forEach((lp: any) => {
                    const resolvedId = lp.user_id || lp.id;
                    if (resolvedId && (resolvedId === ticket.raised_by_user_id || lp.id === ticket.raised_by_user_id)) return;
                    if (levelUsers.some(lu => lu.id === resolvedId)) return;
                    levelUsers.push({
                        id: resolvedId,
                        profile_id: lp.id,
                        full_name: lp.user?.full_name || lp.user?.email || `${lp.first_name || ''} ${lp.last_name || ''}`.trim() || 'Assigned User',
                        email: lp.user?.email || lp.email || '',
                        phone: lp.phone || '',
                        photo_url: lp.user?.user_photo_url || null,
                        employee_code: lp.employee_code || 'N/A',
                        department: lp.department || 'Operations',
                        designation: lp.designation || 'Level Owner',
                        location: lp.location && lp.location.toLowerCase() !== 'hidden' ? lp.location : 'Head Office',
                        is_primary_handler: resolvedId === ticket.assigned_to_user_id
                    });
                });
            }

            // No custom roster for this level: the single resolved handler is the level owner
            if (levelUsers.length === 0 && ticket.assigned_to_details) {
                levelUsers.push({ ...ticket.assigned_to_details, is_primary_handler: true });
            }

            ticket.assigned_level_users = levelUsers;
        } catch (e) {
            console.warn('Could not resolve current level assignee roster:', e);
            ticket.assigned_level_users = ticket.assigned_to_details ? [{ ...ticket.assigned_to_details, is_primary_handler: true }] : [];
        }

        // Enrich resolved_by details
        if (ticket.resolved_by_user_id && (!ticket.resolved_by?.full_name || !ticket.resolved_by?.email)) {
            try {
                const [profRes, userRes] = await Promise.all([
                    supabaseAdmin
                        .from('employee_profiles')
                        .select('first_name, last_name, email')
                        .eq('user_id', ticket.resolved_by_user_id)
                        .maybeSingle(),
                    supabaseAdmin
                        .from('users')
                        .select('full_name, email')
                        .eq('id', ticket.resolved_by_user_id)
                        .maybeSingle()
                ]);

                const rProf = profRes.data;
                const rUser = userRes.data;
                const rName = rUser?.full_name || (rProf ? `${rProf.first_name || ''} ${rProf.last_name || ''}`.trim() : null) || rUser?.email || rProf?.email;
                if (rName) {
                    if (ticket.resolved_by) {
                        ticket.resolved_by.full_name = ticket.resolved_by.full_name || rName;
                    } else {
                        ticket.resolved_by = { id: ticket.resolved_by_user_id, full_name: rName, email: rUser?.email || rProf?.email };
                    }
                }
            } catch (e) {
                console.warn('Error resolving resolver user details:', e);
            }
        }

        // Attach structured submitter details
        if (!ticket.is_anonymous) {
            let submitterManagerName = ticket.employee_snapshot?.manager_name || ticket.employee_snapshot?.reporting_manager_name;
            if (ticket.raised_by_user_id) {
                try {
                    const { data: empProfile } = await supabaseAdmin
                        .from('employee_profiles')
                        .select('reporting_manager_code, reporting_manager_id, reporting_manager:users!reporting_manager_id(full_name, email)')
                        .or(`user_id.eq.${ticket.raised_by_user_id},email.eq.${ticket.raised_by?.email || ''}`)
                        .maybeSingle();

                    if (empProfile) {
                        const trueMgr = (empProfile.reporting_manager as any)?.full_name 
                            || (empProfile.reporting_manager as any)?.email 
                            || empProfile.reporting_manager_code;
                        if (trueMgr) {
                            submitterManagerName = trueMgr;
                            if (ticket.employee_snapshot) {
                                ticket.employee_snapshot.manager_name = trueMgr;
                                ticket.employee_snapshot.manager_code = empProfile.reporting_manager_code;
                            }
                        }
                    }
                } catch (e) {
                    console.warn('Error resolving true submitter manager:', e);
                }
            }

            const submitterPhoto = ticket.raised_by?.user_photo_url || null;
            ticket.submitter_details = {
                id: ticket.raised_by_user_id,
                full_name: ticket.employee_snapshot?.name || ticket.raised_by?.full_name || 'Employee',
                email: ticket.raised_by?.email || '',
                phone: ticket.raised_by?.phone || '',
                photo_url: submitterPhoto,
                avatar_url: submitterPhoto,
                employee_code: ticket.employee_snapshot?.code || 'N/A',
                department: ticket.employee_snapshot?.department || 'Operations',
                location: ticket.employee_snapshot?.location || 'Head Office',
                designation: ticket.employee_snapshot?.designation || 'Staff',
                manager_name: submitterManagerName || 'N/A',
                is_anonymous: false
            };
        } else {
            ticket.submitter_details = {
                id: null,
                full_name: 'Anonymous Employee',
                email: 'hidden',
                phone: 'hidden',
                photo_url: null,
                avatar_url: null,
                employee_code: 'Hidden',
                department: 'Confidential',
                location: 'Hidden',
                designation: 'Confidential',
                manager_name: 'Hidden',
                is_anonymous: true
            };
        }

        // Filter out internal notes for the creator of the request (submitter) and unauthorized users
        const canViewInternalNotes = isSuperAdmin || (isAssigned && !isSubmitter) || (isHrRole && !isSubmitter);

        if (!canViewInternalNotes) {
            if (Array.isArray(ticket.comments)) {
                ticket.comments = ticket.comments.filter((c: any) => !c.is_internal);
            }
            if (Array.isArray(ticket.audit_logs)) {
                ticket.audit_logs = ticket.audit_logs.filter((log: any) => {
                    const action = (log.action || '').toUpperCase();
                    if (action === 'INTERNAL_NOTE_ADDED' || action.includes('INTERNAL_NOTE')) return false;
                    if (log.new_values?.is_internal === true) return false;
                    return true;
                });
            }
        }

        // Strictly mask employee comments and audit logs on anonymous tickets
        if (ticket.is_anonymous || ticket.ticket_type === 'anonymous_feedback') {
            const assignedIds = new Set([
                ticket.assigned_to_user_id,
                ...(Array.isArray(ticket.assigned_history) ? ticket.assigned_history : [])
            ].filter(Boolean));

            if (Array.isArray(ticket.comments)) {
                ticket.comments = ticket.comments.map((c: any) => {
                    const isHandler = c.sender_user_id && assignedIds.has(c.sender_user_id);
                    if (!isHandler) {
                        return {
                            ...c,
                            sender_user_id: null,
                            sender_name: 'Anonymous Employee',
                            sender: { full_name: 'Anonymous Employee', email: null, user_photo_url: null }
                        };
                    }
                    return c;
                });
            }

            if (Array.isArray(ticket.audit_logs)) {
                ticket.audit_logs = ticket.audit_logs.map((log: any) => {
                    const isHandler = log.actor_user_id && assignedIds.has(log.actor_user_id);
                    if (!isHandler) {
                        return {
                            ...log,
                            actor_user_id: null,
                            actor: { full_name: 'Anonymous Employee', email: 'hidden', user_photo_url: null },
                            new_values: log.new_values ? {
                                ...log.new_values,
                                ...(log.new_values.sender_name ? { sender_name: 'Anonymous Employee' } : {})
                            } : log.new_values
                        };
                    }
                    return log;
                });
            }
        }

        ticket.user_is_hr_authority = isHrRole;

        return NextResponse.json({ success: true, data: ticket });
    } catch (err: any) {
        return NextResponse.json({ success: false, error: err.message }, { status: 500 });
    }
}

export async function PATCH(
    request: Request,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const { id } = await params;
        const caller = await resolveCaller(request);
        if (isCallerError(caller)) return caller;
        const body = await request.json();
        // The acting person is always the signed-in caller, never a value from the request body.
        body.actor_user_id = caller.userId;
        if (body.resolved_by_user_id) body.resolved_by_user_id = caller.userId;
        const { status, assigned_to_user_id, current_level, actor_user_id, priority, escalate, escalation_reason, resolution_note, resolved_by_user_id, action, acknowledgement_note } = body;

        const { data: existing, error: fetchErr } = await supabaseAdmin
            .from('hr_tickets')
            .select('*')
            .eq('id', id)
            .single();

        if (fetchErr || !existing) {
            return NextResponse.json({ success: false, error: 'Ticket not found' }, { status: 404 });
        }
        if (!(await inTicketOrg(caller, existing))) return forbidden('Forbidden: no access to this HR ticket');
        {
            const confOrAnon = Boolean(existing.is_confidential) || Boolean(existing.is_anonymous)
                || ['confidential_feedback', 'confidential', 'anonymous_feedback'].includes(existing.ticket_type);
            if (!confOrAnon && !(await mayActOnHrTicket(caller, existing))) return forbidden('Forbidden: you cannot update this HR ticket');
        }

        const cleanUuid = (val: any): string | null => {
            if (!val || typeof val !== 'string') return null;
            const trimmed = val.trim();
            const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(trimmed);
            return isUuid ? trimmed : null;
        };

        const safeActorId = cleanUuid(actor_user_id) || cleanUuid(resolved_by_user_id);
        const safeResolvedById = cleanUuid(resolved_by_user_id) || safeActorId;

        const isConfidential = Boolean(existing.is_confidential) || existing.ticket_type === 'confidential_feedback' || existing.ticket_type === 'confidential';
        const isAnonymous = Boolean(existing.is_anonymous) || existing.ticket_type === 'anonymous_feedback';

        if ((isConfidential || isAnonymous) && safeActorId) {
            const { data: mems } = await supabaseAdmin
                .from('organization_memberships')
                .select('role')
                .eq('user_id', safeActorId)
                .eq('organization_id', existing.organization_id);

            const isSuper = mems && mems.some(m => ['org_super_admin', 'master_admin', 'super_admin'].includes((m.role || '').toLowerCase()));
            const isAssigned = existing.assigned_to_user_id === safeActorId || (Array.isArray(existing.assigned_history) && existing.assigned_history.includes(safeActorId));
            const isSubmitter = existing.raised_by_user_id === safeActorId;

            // Also check if actor is director in employee_profiles
            const { data: actorProfile } = await supabaseAdmin
                .from('employee_profiles')
                .select('is_director_authority')
                .eq('user_id', safeActorId)
                .maybeSingle();
            const isDirector = Boolean(actorProfile?.is_director_authority);

            if (isAnonymous && !isSuper && !isAssigned && !isDirector && !(isSubmitter && (action === 'acknowledge' || action === 'reopen' || status === 'closed' || status === 'reopened'))) {
                return NextResponse.json({ success: false, error: 'Anonymous tickets can only be updated by Org Super Admin, Director, or the assigned handler.' }, { status: 403 });
            }

            if (isConfidential && !isSuper && !isAssigned && !isDirector && !(isSubmitter && (action === 'acknowledge' || action === 'reopen' || status === 'closed' || status === 'reopened'))) {
                return NextResponse.json({ success: false, error: 'Confidential tickets can only be updated by Org Super Admin, Director, or the assigned user.' }, { status: 403 });
            }
        }

        const updates: any = { updated_at: new Date().toISOString() };
        if (status) updates.status = status;
        if (priority) updates.priority = priority;
        if (cleanUuid(assigned_to_user_id)) {
            const targetUserId = cleanUuid(assigned_to_user_id)!;
            if (targetUserId === existing.raised_by_user_id) {
                return NextResponse.json({ success: false, error: 'Cannot assign ticket to the employee who raised it.' }, { status: 400 });
            }

            // Ticket assignment must strictly follow Admin Config
            const tType = existing.ticket_type || 'grievance';
            let configObj: any = {};
            try {
                const { data: orgSettings } = await supabaseAdmin
                    .from('organization_settings')
                    .select('hr_escalation_config, notification_matrix')
                    .eq('organization_id', existing.organization_id)
                    .maybeSingle();
                configObj = orgSettings?.notification_matrix?.hr_escalation_config || orgSettings?.hr_escalation_config || {};
            } catch (cfgErr) {
                console.warn('Could not read admin escalation config on PATCH ticket assignment:', cfgErr);
            }

            const configuredIds = getAllConfiguredAssigneeIds(configObj, tType);
            let isConfigured = configuredIds.has(targetUserId);

            if (!isConfigured) {
                // Check if target user holds an Admin Config designated authority
                const { data: targetProfile } = await supabaseAdmin
                    .from('employee_profiles')
                    .select('is_hr_authority, is_hr_manager_authority, is_director_authority')
                    .eq('user_id', targetUserId)
                    .maybeSingle();

                if (targetProfile?.is_hr_authority || targetProfile?.is_hr_manager_authority || targetProfile?.is_director_authority) {
                    isConfigured = true;
                }
            }

            if (!isConfigured) {
                return NextResponse.json({
                    success: false,
                    error: 'Ticket can only be assigned to a designated handler configured in Admin Config.'
                }, { status: 400 });
            }

            updates.assigned_to_user_id = targetUserId;
        }
        if (resolution_note !== undefined) updates.resolution_note = resolution_note;

        const currentSnapshot = existing.employee_snapshot || {};

        const isSubmitter = Boolean(safeActorId && safeActorId === existing.raised_by_user_id);
        const isAssignedHandler = Boolean(safeActorId && (existing.assigned_to_user_id === safeActorId || (Array.isArray(existing.assigned_history) && existing.assigned_history.includes(safeActorId))));
        const isAcknowledgeAction = action === 'acknowledge';
        const isReopenAction = action === 'reopen' || status === 'reopened';
        const isForceCloseAction = action === 'force_close' || Boolean(body.force_close);

        // Check if actor has HR authority (strictly HR roles only - NOT Super Admins)
        let isHrAuthority = false;
        let isSuperOrHr = false;
        const passedRole = (body.actor_role || body.role || '').toLowerCase().trim();
        if (safeActorId) {
            try {
                const { data: actMems } = await supabaseAdmin
                    .from('organization_memberships')
                    .select('role')
                    .eq('user_id', safeActorId);
                const actRoles = (actMems || []).map((m: any) => (m.role || '').toLowerCase().trim());
                if (passedRole) actRoles.push(passedRole);

                // HR roles only: hr, hr_head, hr_manager, hr_ops, hr_admin, director
                // Super Admins (org_super_admin, ops_super_admin, master_admin, super_admin, property_admin) are NOT HR authorities for force close
                const hrRoleKeywords = ['hr', 'hr_head', 'hr_manager', 'hr_ops', 'hr_admin', 'director'];
                isHrAuthority = actRoles.some((r: string) => {
                    if (['org_super_admin', 'ops_super_admin', 'master_admin', 'super_admin', 'property_admin'].includes(r)) {
                        return false;
                    }
                    return hrRoleKeywords.includes(r) || (r.includes('hr') && !r.includes('super_admin'));
                });

                isSuperOrHr = isHrAuthority || actRoles.some((r: string) =>
                    ['org_super_admin', 'master_admin', 'super_admin', 'ops_super_admin', 'org_admin'].includes(r) || r.includes('admin')
                );

                if (!isHrAuthority) {
                    const { data: actProfile } = await supabaseAdmin
                        .from('employee_profiles')
                        .select('is_hr_authority, is_hr_manager_authority, is_director_authority, department, designation')
                        .eq('user_id', safeActorId)
                        .maybeSingle();
                    if (
                        actProfile?.is_hr_authority ||
                        actProfile?.is_hr_manager_authority ||
                        actProfile?.is_director_authority ||
                        (actProfile?.department && /hr|human resources/i.test(actProfile.department)) ||
                        (actProfile?.designation && /hr|human resources/i.test(actProfile.designation))
                    ) {
                        isHrAuthority = true;
                        isSuperOrHr = true;
                    }
                }
            } catch (authErr) {
                console.warn('Error checking HR authority:', authErr);
            }
        }

        // Submitter cannot resolve, advance status, or force close their own ticket!
        // (Submitters can only acknowledge resolution or reopen)
        if (isSubmitter && !isAcknowledgeAction && !isReopenAction && (status === 'resolved' || status === 'pending_acknowledgement' || action === 'resolve' || status === 'in_progress' || isForceCloseAction)) {
            return NextResponse.json({ success: false, error: 'Ticket submitters cannot resolve, advance status, or force close their own tickets. Resolution must be completed by the assigned handler or HR.' }, { status: 403 });
        }

        // ESCALATED TICKET PROTECTION: Once escalated, previous handlers from earlier levels CANNOT resolve or advance status!
        // Only the CURRENT active handler (assigned_to_user_id) or authorized HR / Super Admin can resolve it.
        const isCurrentActiveHandler = Boolean(safeActorId && existing.assigned_to_user_id === safeActorId);
        if ((status === 'resolved' || status === 'pending_acknowledgement' || action === 'resolve' || status === 'in_progress') && !isCurrentActiveHandler && !isSuperOrHr) {
            return NextResponse.json({ success: false, error: 'Only the current level assignee (or HR authority) can resolve or advance it.' }, { status: 403 });
        }

        // Force close authority check: STRICTLY HR ROLES ONLY (Super Admins and submitters are not allowed)
        if (isForceCloseAction) {
            if (isSubmitter) {
                return NextResponse.json({
                    success: false,
                    error: 'Ticket submitters cannot force close their own tickets.'
                }, { status: 403 });
            }
            if (!isHrAuthority) {
                return NextResponse.json({
                    success: false,
                    error: 'Only HR roles (e.g. HR, HR Head, HR Manager) have permission to force close tickets. Super Admins and other administrative roles cannot force close tickets.'
                }, { status: 403 });
            }
            const forceCloseNote = (body.force_close_note || body.resolution_note || '').trim();
            if (!forceCloseNote) {
                return NextResponse.json({
                    success: false,
                    error: 'A reason note is strictly mandatory to force close this ticket.'
                }, { status: 400 });
            }
        }

        // MANDATORY RESOLUTION NOTE: A ticket cannot be resolved without a non-empty resolution note.
        // For regular resolve actions, a non-empty resolution note is required.
        // For force close, the mandatory force_close_note serves as the resolution note.
        if (!isForceCloseAction && (status === 'resolved' || status === 'pending_acknowledgement' || action === 'resolve' || (status === 'closed' && !isAcknowledgeAction))) {
            const effectiveResolutionNote = (resolution_note !== undefined ? resolution_note : existing.resolution_note)?.trim();
            if (!effectiveResolutionNote) {
                return NextResponse.json({
                    success: false,
                    error: 'A resolution note is strictly mandatory before resolving this ticket.'
                }, { status: 400 });
            }
            updates.resolution_note = effectiveResolutionNote;
        }

        if (isForceCloseAction) {
            // FORCE CLOSE BY HR ROLES ONLY:
            // Submitter acknowledgement is NOT bypassed - ticket transitions to pending_acknowledgement under HR authority
            const forceCloseNote = (body.force_close_note || body.resolution_note || '').trim();
            updates.status = 'pending_acknowledgement';
            updates.resolved_at = new Date().toISOString();
            updates.resolved_by_user_id = safeActorId;
            updates.resolution_note = forceCloseNote;
            currentSnapshot.force_closed = true;
            currentSnapshot.force_closed_at = new Date().toISOString();
            currentSnapshot.force_closed_by_user_id = safeActorId;
            currentSnapshot.force_close_note = forceCloseNote;
            updates.employee_snapshot = currentSnapshot;
        } else if (status === 'resolved' || status === 'pending_acknowledgement' || action === 'resolve') {
            updates.status = 'pending_acknowledgement';
            updates.resolved_at = new Date().toISOString();
            if (safeResolvedById) {
                updates.resolved_by_user_id = safeResolvedById;
            }
        } else if (status === 'closed' || isAcknowledgeAction) {
            if (isAcknowledgeAction || isSubmitter) {
                // Submitter Acknowledgement:
                updates.status = 'closed';
                updates.closed_at = new Date().toISOString();
                currentSnapshot.acknowledged_at = new Date().toISOString();
                currentSnapshot.acknowledged_by_user_id = safeActorId || cleanUuid(body.acknowledged_by_user_id);
                currentSnapshot.acknowledgement_note = acknowledgement_note || 'Confirmed & Acknowledged by Submitter';
                updates.employee_snapshot = currentSnapshot;
            } else {
                // Non-submitter attempts to close directly route to pending_acknowledgement
                updates.status = 'pending_acknowledgement';
                updates.resolved_at = new Date().toISOString();
                if (safeResolvedById) {
                    updates.resolved_by_user_id = safeResolvedById;
                }
            }
        }
        if (status === 'reopened' || action === 'reopen') {
            updates.status = 'reopened';
            updates.reopened_count = (existing.reopened_count || 0) + 1;
        }

        // Manual Level Escalation: only the current handler, only when enabled for this ticket type in Admin Config
        if (escalate) {
            const tType = existing.ticket_type || 'grievance';

            let configObj: any = {};
            try {
                const { data: orgSettings } = await supabaseAdmin
                    .from('organization_settings')
                    .select('hr_escalation_config, notification_matrix')
                    .eq('organization_id', existing.organization_id)
                    .maybeSingle();
                configObj = orgSettings?.notification_matrix?.hr_escalation_config || orgSettings?.hr_escalation_config || {};
            } catch (cfgErr) {
                console.warn('Could not read admin escalation config on PATCH ticket escalation:', cfgErr);
            }

            if (configObj.manual_escalation?.[tType] !== true) {
                return NextResponse.json({ success: false, error: 'Manual escalation is not enabled for this ticket type in Admin Config.' }, { status: 403 });
            }
            if (!safeActorId || existing.assigned_to_user_id !== safeActorId) {
                return NextResponse.json({ success: false, error: 'Only the current handler of this ticket can escalate it.' }, { status: 403 });
            }
            if (['resolved', 'closed', 'pending_acknowledgement', 'cancelled'].includes(existing.status)) {
                return NextResponse.json({ success: false, error: 'Resolved or closed tickets cannot be escalated.' }, { status: 400 });
            }

            const configuredLevels: any[] = Array.isArray(configObj.flow_levels?.[tType]) ? configObj.flow_levels[tType] : [];
            const maxLevel = configuredLevels.length > 0 ? configuredLevels.length : (DEFAULT_LEVEL_OWNER_TYPES[tType]?.length || 4);
            const currentLevel = existing.current_level || 1;
            if (currentLevel >= maxLevel) {
                return NextResponse.json({ success: false, error: 'Ticket is already at the final escalation level.' }, { status: 400 });
            }
            const nextLevel = currentLevel + 1;

            // Resolve next level owner: Admin Config step assignees first, then the level's configured owner type
            let nextAssigneeId: string | null = null;
            // Property-aware: Grievance / HR Query use the ticket property's people when a rule exists
            const levelCustomAssignees = getLevelAssigneeCandidates(configObj, tType, nextLevel, getTicketPropertyId(existing));

            if (levelCustomAssignees.length > 0) {
                const { data: matchedProfiles } = await supabaseAdmin
                    .from('employee_profiles')
                    .select('id, user_id')
                    .or(`id.in.(${levelCustomAssignees.join(',')}),user_id.in.(${levelCustomAssignees.join(',')})`);

                for (const targetId of levelCustomAssignees) {
                    const prof = (matchedProfiles || []).find(p => p.id === targetId || p.user_id === targetId);
                    let resolvedId = prof?.user_id;
                    if (!resolvedId) {
                        const { data: uRec } = await supabaseAdmin
                            .from('users')
                            .select('id')
                            .eq('id', targetId)
                            .maybeSingle();
                        if (uRec?.id) resolvedId = uRec.id;
                    }
                    if (resolvedId && resolvedId !== existing.raised_by_user_id) {
                        nextAssigneeId = resolvedId;
                        break;
                    }
                }

            }

            if (!nextAssigneeId) {
                const ownerType = configuredLevels[nextLevel - 1]?.ownerType || DEFAULT_LEVEL_OWNER_TYPES[tType]?.[nextLevel - 1];
                nextAssigneeId = await resolveOwnerTypeUserId(ownerType, existing);
            }

            if (!nextAssigneeId) {
                return NextResponse.json({ success: false, error: `No owner is configured for Level ${nextLevel}. Assign one in Admin Config → Escalation Tree.` }, { status: 409 });
            }

            updates.current_level = nextLevel;
            updates.status = 'escalated';
            updates.assigned_to_user_id = nextAssigneeId;

            // Recalculate SLA due date for next level based on category configured SLA days
            if (existing.category_id) {
                const { data: cat } = await supabaseAdmin
                    .from('hr_ticket_categories')
                    .select('*')
                    .eq('id', existing.category_id)
                    .maybeSingle();
                const key = `l${nextLevel}_sla_days` as keyof typeof cat;
                const slaDays = (cat && cat[key] !== undefined && cat[key] !== null && !isNaN(Number(cat[key]))) ? Number(cat[key]) : (nextLevel === 2 ? 7 : nextLevel === 3 ? 10 : 12);
                updates.sla_due_at = new Date(Date.now() + slaDays * 24 * 60 * 60 * 1000).toISOString();
            }
        } else if (current_level) {
            updates.current_level = current_level;
        }

        // Maintain assigned_history array in employee_snapshot and root table
        const targetAssignedId = updates.assigned_to_user_id || existing.assigned_to_user_id;
        if (targetAssignedId) {
            const updatedHistory = Array.from(new Set([
                ...(existing.assigned_history || []),
                ...(currentSnapshot.assigned_history || []),
                existing.assigned_to_user_id,
                targetAssignedId
            ])).filter(Boolean);
            currentSnapshot.assigned_history = updatedHistory;
            updates.employee_snapshot = currentSnapshot;
            updates.assigned_history = updatedHistory;
            if (existing.manager_user_id) updates.manager_user_id = existing.manager_user_id;
        }

        const { data: updated, error: updateErr } = await supabaseAdmin
            .from('hr_tickets')
            .update(updates)
            .eq('id', id)
            .select()
            .single();

        if (updateErr) throw updateErr;

        // Audit Log
        let auditAction = 'STATUS_UPDATE';
        if (escalate) {
            auditAction = `ESCALATED_L${updates.current_level}`;
        } else if (isForceCloseAction) {
            auditAction = 'FORCE_CLOSED_BY_HR';
        } else if (action === 'acknowledge' || (updates.status === 'closed' && safeActorId === existing.raised_by_user_id)) {
            auditAction = 'ACKNOWLEDGED_BY_CREATOR';
        } else if (updates.status === 'pending_acknowledgement' || updates.status === 'resolved') {
            auditAction = `RESOLVED_L${existing.current_level || 1}`;
        } else if (updates.status === 'reopened') {
            auditAction = 'REOPENED';
        }

        await supabaseAdmin.from('hr_ticket_audit_logs').insert({
            ticket_id: id,
            actor_user_id: safeActorId,
            action: auditAction,
            old_values: { status: existing.status, level: existing.current_level, assigned_to: existing.assigned_to_user_id },
            new_values: escalate && typeof escalation_reason === 'string' && escalation_reason.trim()
                ? { ...updates, escalation_reason: escalation_reason.trim() }
                : updates
        });

        // Dispatch Omnichannel Notifications
        if (escalate) {
            NotificationService.afterHrTicketEscalated(id, existing.current_level, updates.current_level, false, safeActorId || undefined).catch(err => {
                console.error('[HR Tickets API] afterHrTicketEscalated dispatch error:', err);
            });
        } else if (action === 'acknowledge' || (updates.status === 'closed' && safeActorId === existing.raised_by_user_id)) {
            NotificationService.afterHrTicketAcknowledged(id).catch(err => {
                console.error('[HR Tickets API] afterHrTicketAcknowledged dispatch error:', err);
            });
        } else if (updates.status && updates.status !== existing.status) {
            NotificationService.afterHrTicketStatusUpdated(id, existing.status, updates.status, safeActorId || undefined).catch(err => {
                console.error('[HR Tickets API] afterHrTicketStatusUpdated dispatch error:', err);
            });
        }

        return NextResponse.json({ success: true, data: updated });
    } catch (err: any) {
        return NextResponse.json({ success: false, error: err.message }, { status: 500 });
    }
}
