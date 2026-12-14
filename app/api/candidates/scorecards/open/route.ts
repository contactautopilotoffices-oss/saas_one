import {requireOrgMember} from '../../../recruitment/_lib/auth';
import {NextResponse} from 'next/server';
import {openOwnScorecard,defaultFlowDeps} from '@/backend/lib/candidates/hiring';
import {WRITE_RATE_LIMIT} from '@/backend/lib/candidates/config';
import {errorResponse,readJson,rateLimited,UUID} from '../../_lib/auth';

export async function POST(request:Request){
  const body=await readJson(request);if(body instanceof NextResponse)return body;
  const auth=await requireOrgMember(body.orgId);if(auth.error)return auth.error;
  const limited=rateLimited('write',auth.user.id,WRITE_RATE_LIMIT);if(limited)return limited;
  if(typeof body.scorecardId!=='string'||!UUID.test(body.scorecardId))return NextResponse.json({error:'Scorecard not found.'},{status:404});
  try{return NextResponse.json(await openOwnScorecard(auth.admin,auth.orgId,auth.user.id,body.scorecardId,defaultFlowDeps(auth.orgId)),{headers:{'Cache-Control':'private, no-store'}});}
  catch(error){return errorResponse(error,'Could not open your scorecard.');}
}
