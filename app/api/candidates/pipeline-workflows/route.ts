import { NextResponse } from 'next/server';
import { resolveCandidateAccess } from '@/backend/lib/candidates/access';
import { WRITE_RATE_LIMIT } from '@/backend/lib/candidates/config';
import { workflowBoard, changeWorkflow, workflowAction } from '@/backend/lib/candidates/pipeline-workflow-store';
import { errorResponse, rateLimited, readJson, requireCandidateAccess, requirePositionOwner, UUID } from '../_lib/auth';

export async function GET(request:Request) {
  const q=new URL(request.url).searchParams;
  const auth=await requireCandidateAccess(q.get('orgId'));
  if(auth.error)return auth.error;
  const pos=q.get('positionId');
  if(!pos||!UUID.test(pos))return NextResponse.json({error:'Choose a position.'},{status:400});
  try{
    return NextResponse.json({...await workflowBoard(auth.admin,auth.orgId,pos),canEdit:resolveCandidateAccess(auth.roles,'hr')});
  }catch(e){return errorResponse(e,'Could not load position workflows.');}
}
export async function POST(request:Request){
  const body=await readJson(request);
  if(body instanceof NextResponse)return body;
  const auth=await requireCandidateAccess(body.orgId,'hr');
  if(auth.error)return auth.error;
  const limited=rateLimited('write',auth.user.id,WRITE_RATE_LIMIT);
  if(limited)return limited;
  const action=workflowAction.safeParse(body);
  if(typeof body.positionId!=='string'||!UUID.test(body.positionId)||!action.success)return NextResponse.json({error:'Enter a valid workflow, position and activity selection.'},{status:400});
  try{
    await requirePositionOwner(auth,body.positionId);
    return NextResponse.json(await changeWorkflow(auth.admin,auth.orgId,body.positionId,auth.user.id,action.data));
  }catch(e){return errorResponse(e,'Could not save the pipeline change.');}
}
