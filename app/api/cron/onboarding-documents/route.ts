import { getCandidatesAdmin } from "@/backend/lib/candidates/access";
import { deliverDocumentMail } from "@/backend/lib/candidates/onboarding-document-mail";
import { deliverWorkflowNotice,workflowRpc } from "@/backend/lib/candidates/onboarding-workflow";

export const runtime = "nodejs";
export const maxDuration = 60;
export async function GET(request:Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) return new Response(null,{status:401});
  const db = getCandidatesAdmin();
  const deadline = Date.now()+45_000;
  let sent = 0, failed = 0;
  try { await workflowRpc(db,"mh2_tick",{}); } catch { failed++; }
  try { for(let i=0;i<8 && Date.now()<deadline;i++) if(!await workflowRpc(db,"mh2_retry_handoff",{})) break; } catch { failed++; }
  for (let i=0; i<40 && Date.now()<deadline; i++) {
    const jobs=await Promise.allSettled([deliverDocumentMail(db),deliverWorkflowNotice(db)]);
    for(const job of jobs) {
      if(job.status==="rejected" || job.value==="deferred") failed++;
      else if(job.value==="sent") sent++;
    }
    if(jobs.every(j=>j.status==="rejected" || j.value==="empty")) break;
  }
  return Response.json({sent,failed},{status:failed ? 503 : 200});
}
