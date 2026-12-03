import {NextResponse} from 'next/server';
import {getCandidatesAdmin} from '@/backend/lib/candidates/access';
import {processSourceResumes} from '@/backend/lib/candidates/source-resumes';
export const runtime='nodejs';
export const maxDuration=300;
export async function GET(request:Request) {
  if(!process.env.CRON_SECRET||request.headers.get('authorization')!==`Bearer ${process.env.CRON_SECRET}`)return NextResponse.json({error:'Unauthorized'},{status:401});
  const db=getCandidatesAdmin(),started=Date.now();let organisations=0;
  const jobs=await db.from('candidate_source_resumes').select('organization_id').in('state',['pending','working']).order('updated_at').limit(100);
  if(jobs.error)return NextResponse.json({error:'Apply the candidate enrichment migration.'},{status:503});
  for(const org of new Set((jobs.data??[]).map(j=>j.organization_id as string))) {
    if(Date.now()-started>180000)break;await processSourceResumes(db,org,10);organisations++;
  }
  return NextResponse.json({organisations});
}
