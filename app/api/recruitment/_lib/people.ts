import type { SupabaseClient } from "@supabase/supabase-js";

import { resolveCandidateAccess, type CandidateRoleFacts, canApproveRequisitionAtLevel } from "@/backend/lib/candidates/access";
import { requisitionAccess, activeRoles, approverPools, hierarchyFromEmployees, resolveHierarchy, type PickablePerson } from "@/backend/lib/candidates/requisitions";
import type { RecruitmentConfig, RequisitionHierarchy } from "@/backend/lib/candidates/types";

/** Owner 2026-11-24: the employee master's departments and designations (the active employee profiles of the organisation). */
export async function employeeMasterHierarchy(client: SupabaseClient, orgId: string): Promise<RecruitmentConfig["hierarchy"]> {
  const imported=await client.from('recruitment_employee_master').select('department,designation').eq('organization_id',orgId);
  if(imported.error && !['42P01','PGRST205'].includes(imported.error.code))throw imported.error;
  if(imported.data?.length)return hierarchyFromEmployees(imported.data);
  const { data, error } = await client.from("employee_profiles").select("department, designation")
    .eq("is_active", true).or(`organization_id.eq.${orgId},organization_id.is.null`).limit(10_000);
  if (error) throw error;
  return hierarchyFromEmployees((data ?? []) as { department: string | null; designation: string | null }[]);
}

/** The request form's dropdowns: HR's list from HR Configs when set, else the employee master (never fails: empty on error). */
export async function formHierarchy(client: SupabaseClient, orgId: string, config: RecruitmentConfig): Promise<RequisitionHierarchy> {
  if (config.hierarchy.length) return resolveHierarchy(config, []);
  try {
    return resolveHierarchy(config, await employeeMasterHierarchy(client, orgId));
  } catch (error) {
    console.error("[recruitment] employee master hierarchy failed", error);
    return { departments: [], source: "employee_master" };
  }
}

export async function employeeDepartment(client: SupabaseClient, orgId: string, userId: string): Promise<string | null> {
  const { data, error } = await client.from("employee_profiles").select("organization_id, department, department_ref:departments(name)")
    .eq("user_id", userId).eq("is_active", true).or(`organization_id.eq.${orgId},organization_id.is.null`);
  if (error) throw error;
  const rows = (data ?? []) as unknown as { organization_id: string | null; department: string | null; department_ref: { name: string } | null }[];
  const local = rows.filter(row => row.organization_id === orgId);
  const names = new Map<string, string>();
  for (const row of local.length ? local : rows) {
    const name = row.department?.trim() || row.department_ref?.name.trim();
    if (name) names.set(name.toLowerCase(), name);
  }
  return names.size === 1 ? names.values().next().value ?? null : null;
}

/**
 * Owner 2026-11-20: "You need to have the same data like the one in the task manager" — the people to pick from are the
 * Task Manager's list (active employee profiles: the same names and departments), not only the organisation's members.
 */
export async function taskManagerPeople(): Promise<{ id: string; name: string; department: string | null }[]> {
  const { TaskDatabaseService } = await import("@/task-manager/TaskDatabaseService");
  const all = await TaskDatabaseService.getAllEmployees();
  return all.filter((e) => e.active && e.id).map((e) => ({ id: e.id, name: e.name, department: e.department_name ?? null }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** The HR Head and Director pools (approverPools), from the Task Manager's people and the organisation's roles. */
export async function loadApproverPools(client: SupabaseClient, orgId: string, eligibleRole = canApproveRequisitionAtLevel): Promise<{ hr: PickablePerson[]; directors: PickablePerson[] }> {
  const [people, { roles, names }] = await Promise.all([taskManagerPeople(), activeRoles(client, orgId)]);
  const pools = approverPools(people, roles, names, eligibleRole);
  if (eligibleRole === canApproveRequisitionAtLevel) {
    const {data,error} = await client.rpc("requisition_management_reviewers",{p_org:orgId,p_user:null});
    if(error) throw error;
    const ids=new Set(pools.directors.map(p=>p.id));
    for(const person of data ?? []) if(!ids.has(person.id)) pools.directors.push({...person,role:null});
    pools.directors.sort((a,b)=>a.name.localeCompare(b.name));
  }
  return pools;
}

export async function recruiterChoices(client: SupabaseClient, orgId: string, userId: string, roles: CandidateRoleFacts) {
  const permitted = resolveCandidateAccess(roles, 'configure') || (await requisitionAccess(client, userId, orgId, Promise.resolve(roles))).approverLevels.includes('hr_head');
  if (!permitted) return { permitted, people: [] };
  const { data, error } = await client.rpc('position_recruiters', { p_org: orgId });
  if (error) throw error;
  return { permitted, people: (data ?? []) as {id: string; name: string}[] };
}
