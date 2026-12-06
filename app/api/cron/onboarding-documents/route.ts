import { getCandidatesAdmin } from "@/backend/lib/candidates/access";
import { deliverDocumentMail } from "@/backend/lib/candidates/onboarding-document-mail";

export const runtime = "nodejs";
export const maxDuration = 60;
export async function GET(request:Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) return new Response(null,{status:401});
  const db = getCandidatesAdmin();
  const deadline = Date.now()+45_000;
  let sent = 0, failed = 0;
  for (let i=0; i<40 && Date.now()<deadline; i++) {
    try {
      const outcome = await deliverDocumentMail(db);
      if (outcome === "empty") break;
      if (outcome === "sent") sent++;
    } catch { failed++; break; }
  }
  return Response.json({sent,failed},{status:failed ? 503 : 200});
}
