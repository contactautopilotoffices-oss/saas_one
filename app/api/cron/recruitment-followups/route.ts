import { checkIntegrationHealth } from "@/backend/lib/candidates/integration-health";
import { allRows } from "@/backend/lib/candidates/paged-rows";
import { NextRequest, NextResponse } from "next/server";

import { getCandidatesAdmin } from "@/backend/lib/candidates/access";
import { defaultFlowDeps } from "@/backend/lib/candidates/hiring";
import { organisationsWithRecruitmentFollowups, runRecruitmentFollowups } from "@/backend/lib/candidates/recruitment-followups";
import { indiaWeekday } from "@/backend/lib/candidates/workdays";

export const runtime = "nodejs";
export const maxDuration = 60;

export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const now = new Date();

  const admin = getCandidatesAdmin();
  const deadline = +now + 50_000;
  let sent = 0;
  let failed = 0;
  for(const row of await allRows<{organization_id:string}>((a,b)=>admin.from('organization_settings').select('organization_id').not('recruitment_config','is',null).order('organization_id').range(a,b))){
   if(Date.now()>=deadline)break;
   try{await checkIntegrationHealth(admin,row.organization_id,defaultFlowDeps(row.organization_id),now);}catch(error){failed++;console.error("Recruitment integration check failed",error);}
  }


  if(indiaWeekday(now)===0)return NextResponse.json({sent,failed},{status:failed?500:200});
  for (const orgId of await organisationsWithRecruitmentFollowups(admin)) {
    if (Date.now() >= deadline) break;
    try {
      sent += await runRecruitmentFollowups(admin, orgId, defaultFlowDeps(orgId), now, undefined, deadline);
    } catch (error) {
      failed += 1;
      console.error(`[candidates] recruitment follow-ups failed for ${orgId}`, error);
    }
  }
  return NextResponse.json({ sent, failed }, { status: failed ? 500 : 200 });
}
