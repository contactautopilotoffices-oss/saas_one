import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes, timingSafeEqual } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { OnboardingItem } from "./onboarding";
import { canContactCandidate } from "./candidate-consent";
import { CandidateActionError } from "./records";

export const MAX_DOCUMENT_BYTES = 3 * 1024 * 1024;
const unavailable = () => new CandidateActionError(404, "This link is unavailable. Ask HR for a new onboarding email.");
const normalize = (s: string) => s.trim().toLowerCase();
function key(purpose: string) {
  const raw = Buffer.from(process.env.MH2_DOCUMENT_KEY || "", "base64");
  if (raw.length !== 32) throw new CandidateActionError(503, "HR document collection needs its encryption key configured.");
  return Buffer.from(hkdfSync("sha256", raw, "", "mh2-v1/" + purpose, 32));
}
const digest = (purpose: string, value: string) => createHmac("sha256", key(purpose)).update(value).digest("base64url");

export function documentInvite(org: string, id: string, email: string, now = Date.now()) {
  const base = new URL(process.env.NEXT_PUBLIC_APP_URL || process.env.APP_URL || "https://invalid.invalid");
  if (base.hostname === "invalid.invalid" || (base.protocol !== "https:" && !(base.protocol === "http:" && base.hostname === "localhost"))) {
    throw new CandidateActionError(503, "Configure the HTTPS portal address for onboarding email.");
  }
  const payload = [org,id,digest("recipient",normalize(email)),now + 7 * 86400_000].join(".");
  return new URL("/api/public/hr-onboarding#" + payload + "." + digest("invite",payload),base.origin).href;
}

export function verifyDocumentInvite(token: string, now = Date.now()) {
  const parts = token.split(".");
  const [org,id,recipient,expires,signature] = parts;
  if (parts.length !== 5 || !z.uuid().safeParse(org).success || !z.uuid().safeParse(id).success ||
    !/^\d{13}$/.test(expires) || +expires <= now || !/^[\w-]{43}$/.test(signature)) throw unavailable();
  if (!timingSafeEqual(Buffer.from(signature),Buffer.from(digest("invite",parts.slice(0,4).join("."))))) throw unavailable();
  return { org,id,recipient };
}

export async function candidateDocuments(db: SupabaseClient, token: string) {
  const {org,id,recipient} = verifyDocumentInvite(token);
  const {data,error} = await db.from("hr_onboarding_workspace").select("candidate_id,person,checklist,portal_enabled,cancelled,contact_blocked,activated_at")
    .eq("organization_id",org).eq("case_id",id).maybeSingle();
  if (error) throw error;
  if (!data?.portal_enabled || data.cancelled || data.contact_blocked || data.activated_at || !data.person?.email ||
    digest("recipient",normalize(data.person.email)) !== recipient ||
    (data.candidate_id && !await canContactCandidate(db,org,data.candidate_id))) throw unavailable();
  const items = (data.checklist as OnboardingItem[]).filter(i => i.kind === "document")
    .map(i => ({id:i.id,label:i.label,status:i.status,required:i.required,appointmentLetter:!!i.appointmentLetter,
      hasOriginal:!!i.hasOriginal,originalId:i.originalId,note:i.status === "rejected" ? i.note : null}));
  return { org,id,email:normalize(data.person.email),items };
}

export async function readDocumentBody(request: Request) {
  const reader = request.body?.getReader();
  if (!reader) throw new CandidateActionError(400,"Choose a document.");
  let size = 0;
  const chunks: Uint8Array[] = [];
  try {
    for (;;) {
      const {value,done} = await reader.read();
      if (done) break;
      size += value.length;
      if (size > MAX_DOCUMENT_BYTES) {
        await reader.cancel();
        throw new CandidateActionError(413,"Choose a file of 3 MB or less.");
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  return Buffer.concat(chunks);
}

type FileScope = {org:string; id:string; item:string; actor:string | null; email:string | null; purpose:"appointment" | "submission"; original?:string | null};
function mediaType(bytes: Buffer) {
  if (bytes.subarray(0,5).toString() === "%PDF-" && bytes.subarray(-1024).includes(Buffer.from("%%EOF"))) return "application/pdf";
  if (bytes.subarray(0,3).toString("hex") === "ffd8ff" && bytes.subarray(-2).toString("hex") === "ffd9") return "image/jpeg";
  if (bytes.subarray(0,8).toString("hex") === "89504e470d0a1a0a" && bytes.subarray(-8).toString("hex") === "49454e44ae426082") return "image/png";
  throw new CandidateActionError(400,"Choose a complete PDF, JPEG or PNG file.");
}
export async function onboardingFile(db: SupabaseClient, scope: FileScope, bytes?: Buffer) {
  const {org,id,item,actor,email,purpose} = scope;
  const context = (type:string) => Buffer.from([org,id,item,purpose,type].join("/"));
  let ciphertext: string | null = null;
  let type: string | null = null;
  if (bytes) {
    if (!bytes.length || bytes.length > MAX_DOCUMENT_BYTES) throw new CandidateActionError(400,"Choose a non-empty file of up to 3 MB.");
    type = mediaType(bytes);
    if (purpose === "appointment" && type !== "application/pdf") throw new CandidateActionError(400,"Choose the appointment letter PDF.");
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm",key("file"),iv);
    cipher.setAAD(context(type));
    const data = Buffer.concat([cipher.update(bytes),cipher.final()]);
    ciphertext = Buffer.concat([iv,cipher.getAuthTag(),data]).toString("base64");
  }
  const result = await db.rpc("mh2_document_file",{p_org:org,p_case:id,p_item:item,p_actor:actor,p_email:email,
    p_purpose:purpose,p_type:type,p_ciphertext:ciphertext,p_original:scope.original ?? null});
  if (result.error) {
    const status = ({P4090:409,P4040:404,"42501":403} as Record<string,number>)[result.error.code];
    if (status) throw new CandidateActionError(status,status === 403 ? "You do not have document access for this location." : result.error.message);
    throw new CandidateActionError(503,"The document service is unavailable.");
  }
  if (bytes) return null;
  const file = Buffer.from(result.data.ciphertext,"base64");
  const decipher = createDecipheriv("aes-256-gcm",key("file"),file.subarray(0,12));
  decipher.setAAD(context(result.data.type));
  decipher.setAuthTag(file.subarray(12,28));
  return { type:String(result.data.type), bytes:Buffer.concat([decipher.update(file.subarray(28)),decipher.final()]) };
}

export function documentResponse(file: NonNullable<Awaited<ReturnType<typeof onboardingFile>>>, purpose: string) {
  const ext = file.type === "application/pdf" ? "pdf" : file.type === "image/jpeg" ? "jpg" : "png";
  return new Response(new Uint8Array(file.bytes), {headers:{"Content-Type":file.type,"Content-Disposition":`attachment; filename="${purpose}.${ext}"`,
    "Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer"}});
}
