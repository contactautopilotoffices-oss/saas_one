import type {SupabaseClient} from '@supabase/supabase-js';
import {CandidateActionError,getRecord,refreshSearchText} from './records';

export async function getEnrichment(db:SupabaseClient,orgId:string,id:string) {
  const record=await getRecord(db,orgId,id);
  const [person,conflicts,resumes,observations]=await Promise.all([
    db.from('candidates').select('*').eq('organization_id',orgId).eq('id',record.candidateId).is('removed_at',null).single(),
    db.from('candidate_profile_values').select('id,field,value,source,source_ref,created_at').eq('organization_id',orgId).eq('candidate_id',record.candidateId).eq('state','review').order('created_at',{ascending:false}).limit(200),
    db.from('candidate_source_resumes').select('id,url,state,error,file_id,source').eq('organization_id',orgId).eq('candidate_id',record.candidateId).order('updated_at',{ascending:false}).limit(100),
    db.from('candidate_profile_values').select('field,value,source,source_ref,created_at,state').eq('organization_id',orgId).eq('candidate_id',record.candidateId).order('created_at',{ascending:false}).limit(1000),
  ]);
  if(person.error||conflicts.error||resumes.error||observations.error)throw new CandidateActionError(503,'Apply migration 20261129000016_candidate_enrichment.sql to load source fields.');
  const fields=person.data.profile_data??{};
  return {fields,sources:observations.data??[],conflicts:(conflicts.data??[]).map(row=>({...row,current:row.field.startsWith('custom:')?fields[row.field.slice(7)]??null:person.data[row.field]??null})),resumes:resumes.data??[]};
}
export async function reviewProfileValue(db:SupabaseClient,orgId:string,userId:string,recordId:string,input:{id:string;expected:unknown;accept:boolean}) {
  const record=await getRecord(db,orgId,recordId);
  const own=await db.from('candidate_profile_values').select('id').eq('organization_id',orgId).eq('candidate_id',record.candidateId).eq('id',input.id).maybeSingle();
  if(own.error||!own.data)throw new CandidateActionError(404,'Source value not found.');
  const result=await db.rpc('candidate_review_profile_value',{p_org:orgId,p_id:input.id,p_actor:userId,p_expected:input.expected??null,p_accept:input.accept});
  if(result.error)throw new CandidateActionError(result.error.code==='P4210'?409:500,result.error.code==='P4210'?result.error.message:'Could not review this value. Refresh the profile.');
  await refreshSearchText(db,orgId,[record.candidateId]);
  return {ok:true};
}
