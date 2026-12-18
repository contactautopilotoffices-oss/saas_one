import { mailFailure } from '@/backend/lib/candidates/live-mail';
import { NextResponse } from 'next/server';
import { canManageRecruitmentIntegration, getCandidatesAdmin } from '@/backend/lib/candidates/access';
import { configureInbox, MAIL_CONNECTIONS } from '@/backend/lib/candidates/resume-mail';
import { sendScheduledEmails, syncEmails } from '@/backend/lib/candidates/email';
import { processMailTasks } from '@/backend/lib/candidates/email-work';

export const runtime='nodejs';
export const maxDuration=300;
export async function GET(request:Request) {
  if(!process.env.CRON_SECRET||request.headers.get('authorization')!==`Bearer ${process.env.CRON_SECRET}`)return NextResponse.json({error:'Unauthorized'},{status:401});
  const db=getCandidatesAdmin(),started=Date.now();let synced=0,failed=0;
  // Scheduled emails go first so a slow sync never delays them (stage 2).
  const scheduled=await sendScheduledEmails(db).catch(()=>{mailFailure('scheduled');return {sent:0,failed:1};});
  const due=await db.from(MAIL_CONNECTIONS).select('id,organization_id,connected_by').eq('active',true).eq('email_auto_sync',true).not('refresh_token_enc','is',null)
    .or(`email_last_synced_at.is.null,email_last_synced_at.lt.${new Date(Date.now()-4*60_000).toISOString()}`).order('email_last_synced_at',{ascending:true,nullsFirst:true}).limit(10);
  if(due.error)return NextResponse.json({error:'Could not load email connections. Check the inbox migration.'},{status:503});
  for(const c of due.data??[]) {
    if(Date.now()-started>210_000)break;
    if(!c.connected_by||!await canManageRecruitmentIntegration(c.connected_by,c.organization_id,db)) {
      await db.from(MAIL_CONNECTIONS).update({active:false,email_last_error:'An authorised recruitment user must reconnect this mailbox.'}).eq('organization_id',c.organization_id).eq('id',c.id);continue;
    }
    try {await configureInbox(db,c.organization_id,c.id);await syncEmails(db,c.organization_id,c.id);synced++;await processMailTasks(db,c.organization_id,c.id);}catch{mailFailure('sync');failed++;}
  }
  return NextResponse.json({synced,failed,scheduled});
}
