import { getCandidatesAdmin } from "@/backend/lib/candidates/access";
import { sendDueOnboardingMail } from "@/backend/lib/candidates/onboarding-document-mail";
import { workflowRpc } from "@/backend/lib/candidates/onboarding-workflow";

export const runtime = "nodejs";
export const maxDuration = 60;
export async function GET(request:Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) return new Response(null,{status:401});
  const db = getCandidatesAdmin();
  const deadline = Date.now()+45_000;
  let failed = 0;
  try { await workflowRpc(db,"mh2_tick",{}); } catch { failed++; }
  try { for(let i=0;i<8 && Date.now()<deadline;i++) if(!await workflowRpc(db,"mh2_retry_handoff",{})) break; } catch { failed++; }
  const mail = await sendDueOnboardingMail(db,40,deadline-Date.now());
  failed += mail.failed;
  return Response.json({sent:mail.sent,failed},{status:failed ? 503 : 200});
}
