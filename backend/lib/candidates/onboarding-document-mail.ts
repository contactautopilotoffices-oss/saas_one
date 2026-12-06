import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { canContactCandidate } from "./candidate-consent";
import { companyEmail } from "./company-email";
import { documentInvite } from "./onboarding-documents";
import { escapeReviewText } from "./review-page";
import { channelEnabled } from "./hrms-notifications";
import { loadRecruitmentConfig } from "./requisitions";

export async function deliverDocumentMail(db: SupabaseClient, send = companyEmail) {
  const {data:job,error} = await db.rpc("mh2_claim_document_mail",{});
  if (error) throw error;
  if (!job || job.skipped) return job ? "skipped" : "empty";
  let outcome = "failed";
  try {
    if (!z.email().safeParse(job.recipient).success || (job.candidateId && !await canContactCandidate(db,job.orgId,job.candidateId))) outcome = "blocked";
    else {
      const event = job.feedback ? "onboarding_document_correction" : job.count === 0 ? "onboarding_document_welcome" : "onboarding_document_reminder";
      const { outreach } = await loadRecruitmentConfig(db, job.orgId);
      if (!channelEnabled(outreach, event, "email")) {
        outcome = "skipped";
        return outcome;
      }
      const url = documentInvite(job.orgId,job.caseId,job.recipient);
      const subject = job.feedback ? "Please correct an onboarding document" : job.count === 0 ? "Welcome · Your onboarding documents" : "Reminder · Your onboarding documents";
      const detail = job.feedback ? escapeReviewText(job.feedback) : job.count === 0 ? "Welcome! HR has prepared your document checklist." : "Your onboarding checklist still has documents awaiting upload.";
      await send(db,job.orgId,job.recipient,subject,
        `<p>${detail}</p>
        <p><a href="${escapeReviewText(url)}">Open your private checklist</a></p>
        <p>This personal link is valid for seven days. You can upload files and check feedback from HR without creating an account.</p>
        <p lang="hi">यह निजी लिंक सात दिनों तक मान्य है। दस्तावेज़ अपलोड करने और एचआर की टिप्पणी देखने के लिए इसे खोलें। खाते की आवश्यकता नहीं है।</p>`);
      outcome = "sent";
    }
  } finally {
    const result = await db.rpc("mh2_finish_document_mail",{p_case:job.caseId,p_claim:job.claim,p_outcome:outcome});
    if (result.error) throw result.error;
  }
  return outcome;
}
