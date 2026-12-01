import {after,NextResponse} from 'next/server';
import {z} from 'zod';
import {getEnrichment,reviewProfileValue} from '@/backend/lib/candidates/enrichment';
import {getRecord} from '@/backend/lib/candidates/records';
import {processSourceResumes} from '@/backend/lib/candidates/source-resumes';
import {errorResponse,rateLimited,readJson,requireCandidateAccess} from '../../_lib/auth';
export const runtime='nodejs';
export const maxDuration=60;
type Context={params:Promise<{id:string}>};
export async function GET(request:Request,context:Context) {
  const auth=await requireCandidateAccess(new URL(request.url).searchParams.get('orgId'));if(auth.error)return auth.error;
  try{return NextResponse.json(await getEnrichment(auth.admin,auth.orgId,z.string().uuid().parse((await context.params).id)),{headers:{'Cache-Control':'no-store'}});}catch(e){return errorResponse(e,'Could not load candidate source data.');}
}
export async function POST(request:Request,context:Context) {
  const body=await readJson(request);if(body instanceof NextResponse)return body;
  const auth=await requireCandidateAccess(body.orgId);if(auth.error)return auth.error;
  const limited=rateLimited('profile-enrichment',auth.user.id,{maxRequests:30,windowMs:60000});if(limited)return limited;
  try {
    const id=z.string().uuid().parse((await context.params).id);
    if(body.action==='retry-resume'){
      const record=await getRecord(auth.admin,auth.orgId,id),job=z.string().uuid().parse(body.id);
      const result=await auth.admin.from('candidate_source_resumes').update({state:'pending',error:null,created_by:auth.user.id,updated_at:new Date().toISOString()}).eq('organization_id',auth.orgId).eq('candidate_id',record.candidateId).eq('id',job).eq('state','failed').select('id');
      if(result.error)throw result.error;if(!result.data?.length)return NextResponse.json({error:'Resume already changed. Refresh the profile.'},{status:409});
      after(()=>processSourceResumes(auth.admin,auth.orgId,1));return NextResponse.json({ok:true});
    }
    return NextResponse.json(await reviewProfileValue(auth.admin,auth.orgId,auth.user.id,id,{id:z.string().uuid().parse(body.id),accept:z.boolean().parse(body.accept),expected:body.expected}));
  }catch(e){if(e instanceof z.ZodError)return NextResponse.json({error:'Choose a valid profile action.'},{status:400});return errorResponse(e,'Could not update candidate source data.');}
}
