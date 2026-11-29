import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { CandidateActionError, personColumns, recordColumns, refreshSearchText, validateInput } from './records';
import { CandidateIdentityReview,canonicalCandidateId } from './identity';
import {parsePhone} from './normalize';
import { confirmExtraction } from './resume-extract';

export interface IdentityReviewCandidate { id:string; full_name:string; email:string|null; phone:string|null; alternate_phone:string|null; date_of_birth:string|null }
export interface IdentityReviewItem { id:string; source:string; reason:string; payload:Record<string,unknown>; candidate_ids:string[]; candidates:IdentityReviewCandidate[] }

export async function listIdentityReviews(db:SupabaseClient,orgId:string,page=1) {
  const result=await db.from('candidate_identity_reviews').select('id,source,reason,payload,candidate_ids',{count:'exact'})
    .eq('organization_id',orgId).eq('status','open').order('created_at').order('id').range((page-1)*25,page*25-1);
  if(result.error?.code==='42P01' || result.error?.code==='PGRST205')throw new CandidateActionError(503,'Apply migration 20261129000012_candidate_identity.sql to enable duplicate review.');
  if(result.error)throw result.error;
  const reviews=(result.data??[]) as Omit<IdentityReviewItem,'candidates'>[];
  const ids=[...new Set(reviews.flatMap(r=>r.candidate_ids))];
  const people=ids.length?await db.from('candidates').select('id,full_name,email,phone,alternate_phone,date_of_birth,merged_into').eq('organization_id',orgId).in('id',ids):{data:[],error:null};
  if(people.error)throw people.error;
  const byId=new Map((people.data??[]).map(p=>[p.id,p]));
  for(let depth=0;depth<20;depth++){
    const parents=[...new Set([...byId.values()].flatMap(p=>p.merged_into && !byId.has(p.merged_into)?[p.merged_into as string]:[]))];
    if(!parents.length)break;
    const rows=await db.from('candidates').select('id,full_name,email,phone,alternate_phone,date_of_birth,merged_into').eq('organization_id',orgId).in('id',parents);
    if(rows.error)throw rows.error;
    for(const p of rows.data??[])byId.set(p.id,p);
  }
  const canonical=(id:string)=>{const seen=new Set<string>();while(byId.get(id)?.merged_into && !seen.has(id)){seen.add(id);id=byId.get(id)!.merged_into;}return id;};
  return {reviews:reviews.map(r=>{const candidate_ids=[...new Set(r.candidate_ids.map(canonical))];return {...r,candidate_ids,candidates:candidate_ids.flatMap(id=>byId.has(id)?[byId.get(id)! as IdentityReviewCandidate]:[])};}),total:result.count??0,page};
}

const Decision=z.object({reviewId:z.uuid(),decision:z.enum(['attach','correct','merge']),targetId:z.uuid().nullable(),
  email:z.string().trim().max(200).email().or(z.literal('')).optional(),phone:z.string().trim().max(40).optional(),alternatePhone:z.string().trim().max(40).optional(),confirm:z.literal(true).optional()});

export async function resolveIdentityReview(db:SupabaseClient,orgId:string,actorId:string,input:unknown) {
  const parsed=Decision.safeParse(input);
  if(!parsed.success)throw new CandidateActionError(400,'Check the profile and corrected contact details.');
  const decision=parsed.data;
  for(const phone of [decision.phone,decision.alternatePhone])if(phone && !parsePhone(phone).key && !/^\+[1-9][0-9]{7,14}$/.test(phone.replace(/[\s()-]/g,'')))throw new CandidateActionError(400,'Enter a valid phone with its country code, or clear the incorrect number.');
  const found=await db.from('candidate_identity_reviews').select('*').eq('organization_id',orgId).eq('id',decision.reviewId).maybeSingle();
  if(found.error)throw found.error;
  if(!found.data)throw new CandidateActionError(404,'Identity review not found.');
  const review=found.data;
  if(review.status==='resolved')return review.resolution;
  const reviewedIds=await Promise.all((review.candidate_ids as string[]).map(id=>canonicalCandidateId(db,orgId,id)));
  if(decision.targetId && !reviewedIds.includes(decision.targetId))throw new CandidateActionError(400,'Choose a profile from this review.');
  if(decision.decision==='merge') {
    if(!decision.targetId || !decision.confirm || (review.candidate_ids as string[]).length<2)throw new CandidateActionError(400,'Confirm these profiles belong to the same person and choose the profile to keep.');
    const result=await db.rpc('candidate_merge_identity',{p_org:orgId,p_review:decision.reviewId,p_target:decision.targetId,p_actor:actorId});
    if(result.error)throw new CandidateActionError(409,result.error.message);
    const indexes=await db.rpc('candidate_finalize_identity_indexes',{});if(indexes.error)throw indexes.error;
    await refreshSearchText(db,orgId,[result.data as string]);
    return {candidateId:result.data as string};
  }
  const payload=review.payload as Record<string,unknown>;
  const original=(payload._input??{}) as Record<string,unknown>;
  const selected=decision.targetId?await db.from('candidates').select('full_name,email,phone,alternate_phone').eq('organization_id',orgId).eq('id',decision.targetId).maybeSingle():null;
  if(selected?.error)throw selected.error;
  const inputProfile=validateInput({...original,fullName:original.fullName??payload.full_name??selected?.data?.full_name??'Resume candidate',
    email:decision.email??original.email??payload.email??selected?.data?.email??null,phone:decision.phone??original.phone??payload.phone??selected?.data?.phone??null,alternatePhone:decision.alternatePhone??original.alternatePhone??payload.alternate_phone??selected?.data?.alternate_phone??null},false);
  const profile={...payload,...personColumns(inputProfile),_emails:[],_phones:[]};
  const app={...recordColumns(inputProfile),candidate_source:inputProfile.candidateSource??(({resume:'Resume',spreadsheet:'Spreadsheet',manual:'Manual entry',application:'Application'} as Record<string,string>)[review.source as string]??'Reviewed source')};
  const result=await db.rpc('candidate_apply_identity_review',{p_org:orgId,p_review:decision.reviewId,p_actor:actorId,p_target:decision.targetId,
    p_profile:profile,p_application:app,p_correct:decision.decision==='correct'});
  if(result.error)throw new CandidateActionError(409,result.error.message);
  const outcome=result.data as {candidateId:string;reviewId?:string};
  if(outcome.reviewId)throw new CandidateIdentityReview(outcome.reviewId);
  const indexes=await db.rpc('candidate_finalize_identity_indexes',{});if(indexes.error)throw indexes.error;
  await refreshSearchText(db,orgId,[outcome.candidateId]);
  if(payload._fileId && decision.decision==='attach') {
    try {await confirmExtraction(db,orgId,payload._fileId as string,actorId);}
    catch(error){return {...outcome,resumeNotice:error instanceof Error?error.message:'Resume details can be applied from the resume library.'};}
  }
  return outcome;
}
