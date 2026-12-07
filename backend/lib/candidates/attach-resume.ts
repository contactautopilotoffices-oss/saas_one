import { createHash } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { MAX_RESUME_BYTES, RESUME_TYPES, fileExtension } from './resume-pick';
import { CandidateActionError, getRecord } from './records';
import { prepareResumeUploads, confirmResumeUploads, uploaderName, type ResumeStorage } from './resumes';
import { queueIdentityReview, CandidateIdentityReview } from './identity';
import { recordAction } from './actions';

export async function attachCandidateResume(db:SupabaseClient,storage:ResumeStorage,orgId:string,recordId:string,user:{id:string;email:string|null},file:{name:string;bytes:Uint8Array}) {
  const record=await getRecord(db,orgId,recordId);
  const contentType=RESUME_TYPES[fileExtension(file.name)];
  if(!contentType || !file.bytes.length || file.bytes.length>MAX_RESUME_BYTES)throw new CandidateActionError(400,'Choose a PDF or Word resume, up to 15 MB.');
  const hash=createHash('sha256').update(file.bytes).digest('hex');
  const prepared=await prepareResumeUploads(db,storage,orgId,user,{device:await uploaderName(db,user),files:[{index:0,name:file.name,size:file.bytes.length,sha256:hash}]},{keepAsResume:true});
  const outcome=prepared.files[0];
  if(outcome.outcome==='rejected')throw new CandidateActionError(400,outcome.reason??'This file cannot be uploaded.');
  const found=await db.from('candidate_resume_files').select('id,storage_path,candidate_id,status').eq('organization_id',orgId).eq('sha256',hash).maybeSingle();
  if(found.error)throw found.error;
  if(!found.data)throw new CandidateActionError(409,'Resume upload could not be prepared. Please retry.');
  const stored=found.data;
  if(stored.candidate_id && stored.candidate_id!==record.candidateId) {
    const reviewId=await queueIdentityReview(db,orgId,'resume',stored.id,{_fileId:stored.id,_input:{fullName:record.fullName,email:record.email,phone:record.phone}},
      [stored.candidate_id,record.candidateId],'The same resume is already attached to another profile');
    throw new CandidateIdentityReview(reviewId);
  }
  if(stored.status==='ready' && stored.candidate_id===record.candidateId)return {fileId:stored.id,candidateId:record.candidateId};
  if(stored.status!=='ready') {
    if(!storage.upload)throw new Error('Resume storage cannot accept uploads');
    const uploaded=await storage.upload(stored.storage_path,file.bytes,{contentType,upsert:true});
    if(uploaded.error)throw new CandidateActionError(502,'The candidate was saved, but the resume upload failed. Retry the attachment.');
    const confirmation=await confirmResumeUploads(db,storage,orgId,[stored.id]);
    if(!confirmation.ready.includes(stored.id))throw new CandidateActionError(502,'The resume has not reached storage. Retry the attachment.');
  }
  const saved=await db.from('candidate_resume_files').update({candidate_id:record.candidateId,match_reason:'manual',matched_at:new Date().toISOString()})
    .eq('organization_id',orgId).eq('id',stored.id).eq('status','ready');
  if(saved.error)throw saved.error;
  await recordAction(db,orgId,{id:user.id,name:user.email??'Recruiter'},{candidateId:record.candidateId,applicationId:record.id,action:'remark',remark:`Resume attached: ${file.name}`,meta:{fileId:stored.id}});
  return {fileId:stored.id,candidateId:record.candidateId};
}
