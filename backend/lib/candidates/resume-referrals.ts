import type { SupabaseClient } from '@supabase/supabase-js';
import { allRows } from './paged-rows';
import { CandidateActionError } from './records';
import type { UploadSource } from './types';

export async function resumeReferrers(client: SupabaseClient, orgId: string, ids?: string[]) {
  const rows = await allRows<{ id: string; first_name: string; last_name: string; department: string | null; employee_code: string }>((from, to) => {
    let query = client.from('hr_directory_profiles').select('id,first_name,last_name,department,employee_code').eq('directory_org_id', orgId);
    if (ids) query = query.in('id', ids);
    return query.order('first_name').order('last_name').order('id').range(from, to);
  });
  return rows.map(p => ({ id: p.id, name: [p.first_name.trim(), p.last_name.trim()].filter(Boolean).join(' ') || p.employee_code,
    department: p.department, code: p.employee_code }));
}

export async function resolveResumeReferrals(client: SupabaseClient, orgId: string, sources: (UploadSource | null | undefined)[]) {
  const referrals = sources.filter((s): s is UploadSource => s?.kind === 'employee_referral');
  if (!referrals.length) return;
  const ids = new Set<string>();
  for (const source of referrals) {
    if (!source.referrerId) throw new CandidateActionError(400, 'Select the referring employee from the Employee Directory.');
    ids.add(source.referrerId);
  }
  const people = new Map((await resumeReferrers(client, orgId, [...ids])).map(p => [p.id, p.name]));
  for (const source of referrals) {
    const name = people.get(source.referrerId!);
    if (!name) throw new CandidateActionError(400, 'Select a referring employee from this organization’s Employee Directory.');
    source.name = name;
  }
}
