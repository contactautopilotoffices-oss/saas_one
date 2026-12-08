import { getCandidatesAdmin } from "@/backend/lib/candidates/access";
import { candidateDocuments, documentResponse, MAX_DOCUMENT_BYTES, onboardingFile, portalExtras, portalOfferLetter, readDocumentBody, verifyDocumentInvite } from "@/backend/lib/candidates/onboarding-documents";
import { reviewPage } from "@/backend/lib/candidates/review-page";
import { errorResponse, rateLimited, UUID } from "../../candidates/_lib/auth";

export const runtime = "nodejs";
const headers = {"Cache-Control":"private, no-store","Referrer-Policy":"no-referrer","X-Content-Type-Options":"nosniff"};

export function GET() {
  const body = `<section class="rf-card"><h1>Your onboarding documents</h1>
  <p>Upload each document as a PDF, JPEG or PNG, up to 3 MB per file.</p>
  <details lang="hi"><summary>हिन्दी में सहायता</summary><p>हर दस्तावेज़ के सामने फ़ाइल चुनें और अपलोड करें। PDF, JPEG या PNG फ़ाइल 3 MB तक हो सकती है। नियुक्ति पत्र डाउनलोड करें, हस्ताक्षर करें और उसकी साफ़ तस्वीर या स्कैन अपलोड करें। एचआर सुधार माँगे तो उनकी टिप्पणी पढ़कर नई फ़ाइल भेजें। जॉइनिंग की तारीख़ की पुष्टि करें या एचआर के लिए संदेश छोड़ें।</p></details>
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
    if (!item && request.method === "POST" && params.has("offer")) {
      return documentResponse(await portalOfferLetter(db,portal.org,portal.offerId),"offer-letter");
    }
    if (!item && request.method === "POST") {
      const action=params.get("response") || "view";
      if (!["view","confirm","contact"].includes(action)) return Response.json({error:"Choose a joining response."},{status:400,headers});
      const note=action==="contact" ? (await readDocumentBody(request,2000)).toString("utf8").trim() : "";
      const {data,error}=await db.rpc("mh2_candidate_response",{p_org:portal.org,p_case:id,p_email:portal.email,p_action:action,p_note:note});
      if (error) return Response.json({error:"Unable to update your joining response. Refresh the checklist."},{status:error.code==="42501"?403:409,headers});
      return Response.json({items:portal.items,joining:data,...await portalExtras(db,portal.org,portal.offerId)},{headers});
    }
    if (!item || !UUID.test(item) || (original && !UUID.test(original)) || !portal.items.some(i=>i.id===item)) return Response.json({error:"Choose a checklist document."},{status:400,headers});
    const upload = request.method === "PUT";
    const code=portal.items.find(i=>i.id===item)?.code;
    let bytes:Buffer|undefined, identifier:{code:string;value:string}|undefined;
    if (upload && (code==="pan" || code==="bank")) {
      const type=request.headers.get("content-type") || "";
      if (!type.startsWith("multipart/form-data;")) return Response.json({error:"Enter the identifier with the document."},{status:400,headers});
      const body=await readDocumentBody(request,MAX_DOCUMENT_BYTES+8192);
      const form=await new Response(new Uint8Array(body),{headers:{"Content-Type":type}}).formData();
      const file=form.get("file"),value=form.get("number");
      if (!(file instanceof Blob) || typeof value!=="string") return Response.json({error:"Enter the identifier and choose the proof file."},{status:400,headers});
      bytes=Buffer.from(await file.arrayBuffer()); identifier={code,value};
    } else if (upload) bytes=await readDocumentBody(request);
    const result = await onboardingFile(db,{org:portal.org,id,item,original,email:portal.email,actor:null,purpose:upload ? "submission" : "appointment"},bytes,identifier);
    return result ? documentResponse(result,"appointment-letter") : Response.json({ok:true},{headers});
  } catch (error) { return errorResponse(error,"Couldn't open the onboarding document."); }
}
export const POST = handle;
export const PUT = handle;
