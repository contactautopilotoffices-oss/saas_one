import type { SupabaseClient } from "@supabase/supabase-js";
import {canonicalCandidateId} from './identity';

const missingFields = (e: { code?: string; message?: string } | null) =>
  !!e && ["42703", "PGRST204"].includes(e.code ?? "") && /consent_status|do_not_contact_at/.test(e.message ?? "");

export async function candidateConsent(client: SupabaseClient, orgId: string, id: string): Promise<CandidateConsent | null> {
  id=await canonicalCandidateId(client,orgId,id);
  const lookup = (columns: string) => client.from("candidates").select(columns)
    .eq("organization_id", orgId).eq("id", id).maybeSingle();
  const current = await lookup("id, consent_status, consent_at, consent_basis, do_not_contact_at, blacklisted_at, removed_at");
  if (missingFields(current.error)) {
    const legacy = await lookup("id, consent_at, consent_basis, blacklisted_at, removed_at");
    if (legacy.error || !legacy.data) return null;
    return { ...(legacy.data as unknown as CandidateConsent), consent_status: "legacy", do_not_contact_at: null };
  }
  if (current.error) return null;
  return current.data as unknown as CandidateConsent | null;
}

export interface CandidateConsent {
  id: string;
  consent_status: "pending" | "verified" | "archived" | "legacy";
  consent_at: string | null;
  consent_basis: string | null;
  do_not_contact_at: string | null;
  blacklisted_at: string | null;
  removed_at: string | null;
}

export const canUseCandidate = (p: CandidateConsent | null) =>
  !!p && !p.removed_at && !p.do_not_contact_at;

export async function canContactCandidate(client: SupabaseClient, orgId: string, id: string): Promise<boolean> {
  const p = await candidateConsent(client, orgId, id);
  return canUseCandidate(p) && !p?.blacklisted_at;
}

export async function eligibleCandidateIds(client: SupabaseClient, orgId: string, ids: string[]): Promise<Set<string>> {
  const eligible = new Set<string>();
  for (let i = 0; i < ids.length; i += 100) {
    const batch = ids.slice(i, i + 100);
    const query=()=>client.from("candidates").select("id, do_not_contact_at").eq("organization_id", orgId)
      .in("id", batch).is("do_not_contact_at", null).is("removed_at", null);
    let result=await query().is('merged_into',null);
    if(result.error && /merged_into/.test(result.error.message??''))result=await query();
    if (missingFields(result.error)) return new Set(ids);
    if (result.error) throw result.error;
    for (const row of result.data ?? []) eligible.add(row.id);
  }
  return eligible;
}

export async function recordPublicConsent(client: SupabaseClient, orgId: string, id: string, basis: "Job application form" | "Screening questions") {
  const values = { consent_at: new Date().toISOString(), consent_basis: basis };
  let { error } = await client.from("candidates").update({ ...values, consent_status: "verified", consent_evidence: "Accepted the candidate form notice" })
    .eq("organization_id", orgId).eq("id", id).is("removed_at", null).is("do_not_contact_at", null);
  if (missingFields(error)) ({ error } = await client.from("candidates").update(values).eq("organization_id", orgId).eq("id", id).is("removed_at", null));
  if (error) throw error;
}
