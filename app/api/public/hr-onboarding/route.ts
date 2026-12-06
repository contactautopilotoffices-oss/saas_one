import { getCandidatesAdmin } from "@/backend/lib/candidates/access";
import { candidateDocuments, documentResponse, onboardingFile, readDocumentBody, verifyDocumentInvite } from "@/backend/lib/candidates/onboarding-documents";
import { reviewPage } from "@/backend/lib/candidates/review-page";
import { errorResponse, rateLimited, UUID } from "../../candidates/_lib/auth";

export const runtime = "nodejs";
const headers = {"Cache-Control":"private, no-store","Referrer-Policy":"no-referrer","X-Content-Type-Options":"nosniff"};

export function GET() {
  const body = `<section class="rf-card"><h1>Your onboarding documents</h1>
  <p>Upload each document as a PDF, JPEG or PNG, up to 3 MB per file.</p>
  <p id="message" role="status" aria-live="polite">Loading your checklist…</p>
  <div id="documents" class="rf-stack"></div><noscript>Enable JavaScript to use your private checklist.</noscript></section>
  <script src="/apply/assets/onboarding-documents.js" defer></script>`;
  return new Response(reviewPage("Your onboarding documents",body,"Candidate onboarding",false),{headers:{...headers,
    "Content-Type":"text/html; charset=utf-8","Content-Security-Policy":"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"}});
}

async function handle(request:Request) {
  try {
    const token = (request.headers.get("authorization") || "").replace(/^Bearer /,"");
    const {id} = verifyDocumentInvite(token);
    const limit = rateLimited("mh2-portal",id,{maxRequests:90,windowMs:60_000});
    if (limit) return limit;
    const db = getCandidatesAdmin();
    const portal = await candidateDocuments(db,token);
    const params = new URL(request.url).searchParams;
    const item = params.get("item"), original = params.get("original");
    if (!item && request.method === "POST") return Response.json({items:portal.items},{headers});
    if (!item || !UUID.test(item) || (original && !UUID.test(original)) || !portal.items.some(i=>i.id===item)) return Response.json({error:"Choose a checklist document."},{status:400,headers});
    const upload = request.method === "PUT";
    const result = await onboardingFile(db,{org:portal.org,id,item,original,email:portal.email,actor:null,purpose:upload ? "submission" : "appointment"},
      upload ? await readDocumentBody(request) : undefined);
    return result ? documentResponse(result,"appointment-letter") : Response.json({ok:true},{headers});
  } catch (error) { return errorResponse(error,"Couldn't open the onboarding document."); }
}
export const POST = handle;
export const PUT = handle;
