import { after, NextResponse } from 'next/server';
import { attachCandidateResume } from '@/backend/lib/candidates/attach-resume';
import { MAX_RESUME_BYTES, RESUME_RATE_LIMIT, RESUME_TEXT_BUDGET_MS, RESUME_EXTRACT_BUDGET_MS } from '@/backend/lib/candidates/config';
import { resumeStorage } from '@/backend/lib/candidates/resumes';
import { processResumeText } from '@/backend/lib/candidates/resume-text';
import { processResumeExtraction } from '@/backend/lib/candidates/resume-extract';
import { errorResponse, rateLimited, requireCandidateAccess, UUID } from '../../_lib/auth';

export const runtime='nodejs';
export const maxDuration=60;
export async function POST(request:Request,{params}:{params:Promise<{id:string}>}) {
  const {id}=await params;
  if(!UUID.test(id))return NextResponse.json({error:'Candidate not found.'},{status:404});
  const form=await request.formData().catch(()=>null);
  const auth=await requireCandidateAccess(form?.get('orgId'),'hr');if(auth.error)return auth.error;
  const limited=rateLimited('resumes',auth.user.id,RESUME_RATE_LIMIT);if(limited)return limited;
  const file=form?.get('resume');
  if(!(file instanceof File) || !file.size || file.size>MAX_RESUME_BYTES)return NextResponse.json({error:'Choose a PDF or Word resume, up to 15 MB.'},{status:400});
  try{
    const storage=resumeStorage(auth.admin);
    const result=await attachCandidateResume(auth.admin,storage,auth.orgId,id,{id:auth.user.id,email:auth.user.email??null},{name:file.name,bytes:new Uint8Array(await file.arrayBuffer())});
    after(async()=>{await processResumeText(auth.admin,storage,auth.orgId,{budgetMs:RESUME_TEXT_BUDGET_MS.afterUpload-RESUME_EXTRACT_BUDGET_MS.afterUpload+10000});await processResumeExtraction(auth.admin,auth.orgId,{budgetMs:RESUME_EXTRACT_BUDGET_MS.afterUpload});});
    return NextResponse.json(result);
  }catch(error){return errorResponse(error,'Could not attach the resume.');}
}
