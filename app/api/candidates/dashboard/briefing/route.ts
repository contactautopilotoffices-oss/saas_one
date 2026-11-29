import {NextResponse} from 'next/server';
import {dashboardBrief} from '@/backend/lib/candidates/dashboard-brief';
import {recruitmentDashboard} from '@/backend/lib/candidates/recruitment-dashboard';
import {resolveCandidateAccess} from '@/backend/lib/candidates/access';
import {errorResponse,readJson,requireCandidateAccess,rateLimited} from '../../_lib/auth';

export const runtime='nodejs';
export const maxDuration=30;
export async function POST(request:Request){
  const body=await readJson(request);if(body instanceof NextResponse)return body;
  const auth=await requireCandidateAccess(body.orgId,'reports');if(auth.error)return auth.error;
  const limited=rateLimited('dashboard-brief',auth.user.id,{maxRequests:20,windowMs:60_000});if(limited)return limited;
  if(body.scope!=='mine'&&body.scope!=='team')return NextResponse.json({error:'Choose My work or Team activity.'},{status:400});
  if(!resolveCandidateAccess(auth.roles,'hr'))return NextResponse.json({error:'Recruitment activity is available to HR.'},{status:403});
  try{
    const now=new Date();
    const data=await recruitmentDashboard(auth.admin,auth.orgId,now,false,{userId:auth.user.id,roles:auth.roles});
    return NextResponse.json(await dashboardBrief(auth.orgId,auth.user.id,data,body.scope,now),{headers:{'Cache-Control':'private, no-store'}});
  }catch(error){return errorResponse(error,'AI briefing is unavailable. Your current work is shown below.');}
}
