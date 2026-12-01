import { after, NextResponse } from 'next/server';
import { listIdentityReviews, resolveIdentityReview } from '@/backend/lib/candidates/identity-review';
import { indexPending } from '@/backend/lib/candidates/indexing';
import { WRITE_RATE_LIMIT } from '@/backend/lib/candidates/config';
import { errorResponse, rateLimited, readJson, requireCandidateAccess } from '../_lib/auth';

export async function GET(request:Request) {
  const params=new URL(request.url).searchParams;
  const auth=await requireCandidateAccess(params.get('orgId'),'hr');
  if(auth.error)return auth.error;
  try{const page=Math.max(1,Math.min(10000,Math.floor(Number(params.get('page')))||1));return NextResponse.json(await listIdentityReviews(auth.admin,auth.orgId,page),{headers:{'Cache-Control':'private, no-store'}});}
  catch(error){return errorResponse(error,'Could not load duplicate reviews.');}
}
export async function PATCH(request:Request) {
  const body=await readJson(request);if(body instanceof NextResponse)return body;
  const auth=await requireCandidateAccess(body.orgId,'hr');if(auth.error)return auth.error;
  const limited=rateLimited('write',auth.user.id,WRITE_RATE_LIMIT);if(limited)return limited;
  try{
    const result=await resolveIdentityReview(auth.admin,auth.orgId,auth.user.id,body);
    after(()=>indexPending(auth.admin,auth.orgId));
    return NextResponse.json(result);
  }catch(error){return errorResponse(error,'Could not resolve this identity review.');}
}
