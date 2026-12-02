import { createHash } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { CandidateActionError } from './errors';

export class CandidateIdentityReview extends CandidateActionError {
  constructor(readonly reviewId: string) { super(409, 'These details need HR identity review. The incoming details have been saved in Candidates → Duplicate review.'); }
}

export async function canonicalCandidateId(client:SupabaseClient,orgId:string,id:string):Promise<string> {
  const result=await client.rpc('candidate_canonical_id',{p_org:orgId,p_id:id});
  if(result.error?.code==='PGRST202' || result.error?.code==='42883')return id;
  if(result.error)throw result.error;
  return (result.data as string|null)??id;
}

export async function saveCandidateIdentity(client: SupabaseClient, orgId: string, profile: Record<string, unknown>, options: {
  actor: string | null; source: string; reference?: string; candidateId?: string; edit?: boolean; release?: boolean;
}) {
  const { data, error } = await client.rpc('candidate_resolve_identity', {
    p_org: orgId, p_profile: profile, p_actor: options.actor, p_source: options.source,
    p_ref: options.reference ?? createHash('sha256').update(JSON.stringify(profile)).digest('hex'),
    p_candidate: options.candidateId ?? null, p_edit: options.edit ?? false, p_release: options.release ?? false,
  });
  if (error?.code === 'PGRST202' || error?.code === '42883') throw new CandidateActionError(503, 'Unified candidate matching needs database migration 20261129000012_candidate_identity.sql.');
  if (error?.code === 'P4210' || error?.code === '23505') throw new CandidateActionError(409, error.message);
  if (error) throw error;
  const result = data as { candidateId?: string; matchedExisting?: boolean; reviewId?: string };
  if (result.reviewId) throw new CandidateIdentityReview(result.reviewId);
  if (!result.candidateId) throw new Error('Candidate identity could not be saved');
  return { candidateId: result.candidateId, matchedExisting: Boolean(result.matchedExisting) };
}

export async function candidateIdentityIds(client: SupabaseClient, orgId: string, id: string): Promise<string[]> {
  const ids = new Set([id]);
  for (let depth = 0; depth < 20; depth++) {
    const { data, error } = await client.from('candidates').select('id').eq('organization_id', orgId).in('merged_into', [...ids]);
    if (error?.code === '42703' || error?.code === 'PGRST204') return [id];
    if (error) throw error;
    const added = (data ?? []).filter(row => !ids.has(row.id));
    if (!added.length) return [...ids];
    added.forEach(row => ids.add(row.id));
  }
  throw new Error('Candidate merge history is too deep');
}

export async function queueIdentityReview(client: SupabaseClient, orgId: string, source: string, reference: string, payload: Record<string, unknown>, ids: string[], reason: string) {
  const { data, error } = await client.rpc('candidate_queue_identity', { p_org: orgId, p_source: source, p_ref: reference, p_payload: payload, p_ids: ids, p_reason: reason });
  if (error) throw error;
  return data as string;
}
