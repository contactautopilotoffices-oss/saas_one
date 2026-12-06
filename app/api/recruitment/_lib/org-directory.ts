import type { SupabaseClient } from '@supabase/supabase-js';
import type { NoticeRules, OrgEdit, OrgSnapshot } from '@/backend/lib/candidates/org-workflow';
import { CandidateActionError } from '@/backend/lib/candidates/errors';

export async function orgDirectory(client: SupabaseClient, org: string): Promise<OrgSnapshot> {
  const { data, error } = await client.rpc('recruitment_org_snapshot', { p_org: org });
  if (error) throw error;
  return data;
}

export async function saveOrgDirectory(
  client: SupabaseClient,
  org: string,
  actor: string,
  revision: string,
  changes: { people?: OrgEdit[]; heads?: OrgSnapshot['heads']; rules?: NoticeRules; hrReviewerIds?: string[] },
): Promise<OrgSnapshot> {
  const { data, error } = await client.rpc('save_recruitment_org', {
    p_org: org,
    p_actor: actor,
    p_revision: revision,
    p_changes: changes,
  });
  if (error) {
    if (['40001', '23514', 'P0001', 'P0002'].includes(error.code))
      throw new CandidateActionError(error.code === '40001' ? 409 : 400, error.message);
    throw error;
  }
  return data;
}

export function eligibleEmployees(snapshot: OrgSnapshot) {
  return snapshot.people.flatMap((p) =>
    p.user_id && p.login_active ? [{ id: p.user_id, name: p.name, department: p.department }] : [],
  );
}
