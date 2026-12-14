import { documentResponse, onboardingFile, readDocumentBody } from "@/backend/lib/candidates/onboarding-documents";
import { errorResponse, rateLimited, requireCandidateAccess, UUID } from "../../_lib/auth";

export const runtime = "nodejs";
async function handle(request: Request) {
  const params = new URL(request.url).searchParams;
  const auth = await requireCandidateAccess(params.get("orgId"),"hr");
  if (auth.error) return auth.error;
  if (!auth.roles.orgRoles.some(role => ["hr_ops","hr_head"].includes(role))) return Response.json({error:"HR document access is required."},{status:403});
  const limit = rateLimited("mh2-files",auth.user.id,{maxRequests:90,windowMs:60_000});
  if (limit) return limit;
  const id = params.get("caseId"), item = params.get("itemId");
  if (!id || !item || !UUID.test(id) || !UUID.test(item)) return Response.json({error:"Choose a case and document."},{status:400});
  const upload = request.method === "PUT";
  try {
    const result = await onboardingFile(auth.admin,{org:auth.orgId,id,item,actor:auth.user.id,email:null,purpose:upload ? "appointment" : "submission"},
      upload ? await readDocumentBody(request) : undefined);
    return result ? documentResponse(result,"candidate-document") : Response.json({ok:true});
  } catch (error) { return errorResponse(error,"Couldn't access the onboarding file."); }
}
export const GET = handle;
export const PUT = handle;
