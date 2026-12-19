import { NextResponse } from 'next/server';
import { getCandidatesAdmin } from '@/backend/lib/candidates/access';
import { runCvWorker } from '@/backend/lib/candidates/cv-review';
import { mailFailure } from '@/backend/lib/candidates/live-mail';

export const runtime='nodejs';
export const maxDuration=300;

export async function GET(request:Request) {
  if (!process.env.CRON_SECRET || request.headers.get('authorization')!=='Bearer '+process.env.CRON_SECRET)
    return NextResponse.json({error:'Unauthorized'},{status:401});
  try {
    const db=getCandidatesAdmin();
    const result=await runCvWorker(db);
    if (new Date().getUTCMinutes()===0) {
      const cleanup=await db.from('candidate_cv_jobs').delete().eq('state','done').lt('created_at',new Date(Date.now()-30*86400000).toISOString());
      if (cleanup.error) mailFailure('cv-cleanup');
    }
    return NextResponse.json(result);
  } catch {
    mailFailure('cv-worker');
    return NextResponse.json({error:'Could not run CV review.'},{status:503});
  }
}
