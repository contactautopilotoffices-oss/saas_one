import { SOURCE_KIND_LABELS } from "./types";
import { POSTING_CHANNELS } from "./sourcing-types";
/**
 * Outreach settings (owner 2026-11-24, from the 23 Nov HR meeting): the job application form's questions, the message
 * templates for bulk WhatsApp and email, and the automatic outreach when a hiring request is approved. All three are
 * HR's to change in Recruitment → Outreach, never in code; they are kept in organization_settings.recruitment_config
 * under `outreach`. This file is pure (no database): parsing, defaults, validation and filling in the placeholders.
 */
import { z } from "zod";
import { isSelectionStage, type StageDef } from "./stage-list";
import type { StageNotification } from "./types";

// The job application form ----------------------------------------------------------------------------------------------

export const APPLICATION_FIELD_TYPES = ["text", "textarea", "number", "email", "phone", "select", "radio", "checkbox", "date", "file"] as const;
export type ApplicationFieldType = (typeof APPLICATION_FIELD_TYPES)[number];
export const hasApplicationChoices = (type: ApplicationFieldType) => type === "select" || type === "radio" || type === "checkbox";

/** Where an answer goes on the candidate's record ("" = kept with the application only). */
export const APPLICATION_TARGETS = {
  fullName: "Full name",
  email: "Email",
  phone: "Mobile number",
  location: "Current city",
  preferredLocations: "Preferred locations",
  currentOrganization: "Current company",
  currentDesignation: "Current designation",
  totalExpYears: "Total experience (years)",
  relevantExpYears: "Relevant experience (years)",
  noticePeriodDays: "Notice period (days)",
  currentInhand: "Current in-hand salary (₹ / month)",
  expectedInhand: "Expected in-hand salary (₹ / month)",
  skills: "Key skills",
  ugQualification: "Graduation",
  pgQualification: "Post-graduation",
  institute: "Institute",
  industry: "Industry",
  resume: "Resume file",
} as const;
export type ApplicationTarget = keyof typeof APPLICATION_TARGETS;
/** Every form has these three, so an application always reaches a person (matched by email, then mobile). */
export const REQUIRED_TARGETS: readonly ApplicationTarget[] = ["fullName", "email", "phone"];

export interface ApplicationField {
  id: string;
  label: string;
  type: ApplicationFieldType;
  required: boolean;
  help?: string;
  /** Choices offered by a dropdown, radio group, or checkbox group. */
  options?: string[];
  target?: ApplicationTarget | null;
}
export interface ApplicationFormConfig {
  title: string;
  intro: string;
  fields: ApplicationField[];
  consentText: string;
  thanks: string;
  allowEdits?: boolean;
}

/** The standard form, as HR's Google Form asked it (23 Nov meeting); HR edits it from here. */
export const DEFAULT_APPLICATION_FORM: ApplicationFormConfig = {
  title: "Job application",
  allowEdits: false,
  intro: "Thank you for your interest in working with us. It takes about three minutes.",
  fields: [
    { id: "full_name", label: "Full name", type: "text", required: true, target: "fullName" },
    { id: "email", label: "Email", type: "email", required: true, target: "email" },
    { id: "phone", label: "Mobile number", type: "phone", required: true, target: "phone" },
    { id: "city", label: "Current city", type: "text", required: true, target: "location" },
    { id: "preferred_locations", label: "Locations you can work from", type: "text", required: false, help: "Separate them with commas", target: "preferredLocations" },
    { id: "company", label: "Current company", type: "text", required: false, target: "currentOrganization" },
    { id: "designation", label: "Current designation", type: "text", required: false, target: "currentDesignation" },
    { id: "total_exp", label: "Total experience (years)", type: "number", required: true, target: "totalExpYears" },
    { id: "relevant_exp", label: "Relevant experience (years)", type: "number", required: false, target: "relevantExpYears" },
    { id: "current_salary", label: "Current in-hand salary (₹ per month)", type: "number", required: false, target: "currentInhand" },
    { id: "expected_salary", label: "Expected in-hand salary (₹ per month)", type: "number", required: true, target: "expectedInhand" },
    { id: "notice", label: "Notice period (days)", type: "number", required: true, help: "0 if you can join now", target: "noticePeriodDays" },
    { id: "qualification", label: "Highest qualification", type: "text", required: false, target: "ugQualification" },
    { id: "skills", label: "Key skills", type: "text", required: false, help: "Separate them with commas", target: "skills" },
    { id: "linkedin", label: "LinkedIn profile", type: "text", required: false, target: null },
    { id: "reason", label: "Why are you looking for a change?", type: "textarea", required: false, target: null },
    { id: "resume", label: "Resume", type: "file", required: true, help: "PDF or Word, up to 4 MB", target: "resume" },
  ],
  consentText: "I agree that Autopilot Offices may keep these details to consider me for this and future roles, and contact me about them. I can ask for them to be removed at any time.",
  thanks: "Thank you. Your application has reached our recruitment team; we will be in touch if your profile fits.",
};

// The message templates ----------------------------------------------------------------------------------------------

export const PLACEHOLDERS = {
  event_subject: 'Subject supplied by the recruitment event',
  event_details: 'Details supplied by the recruitment event',
  reviewer_name: 'Assigned reviewer',
  department: 'Hiring department',
  decision: 'Review outcome',
  action_link: 'Destination for this message',
  recruiter_contact:"Recruiter email or phone",
  joining_date:"Joining date",
  joining_venue:"Joining location",
  first_name: "The candidate's first name",
  full_name: "The candidate's full name",
  candidate_name: 'The candidate’s name on the approval request',
  role: "The position designation and department",
  location: "The role's location",
  company: "Your company's name",
  company_profile: "The link to your company profile (Outreach → Automatic)",
  application_link: "The candidate's own link to the job application form",
  recruiter_name: "The name of the person sending",
  screening_link: "The candidate's own link to the screening questions",
  round: "The interview round (e.g. L1)",
  interview_time: "When the interview is (e.g. Fri, 28 Nov 2026 at 11:00 am (IST))",
  interview_page: "The interview's page: the job, the company profile, the guidelines, how to join, and Yes / No",
  guidelines: "The interview guidelines, on one line",
  assignment_title: "The assignment's title",
  due_date: "When the assignment is due (e.g. Mon, 1 Dec 2026 at 6:00 pm (IST))",
  assignment_link: "The candidate's own link to the assignment (the brief, the files, and where to submit)",
  documents_link: "The candidate's own link to upload their documents",
  loi_link: "The candidate's own link to the letter of intent (the salary breakup, Accept / Decline)",
  approval_link: 'The assigned reviewer’s candidate approval link',
  scorecard_link: 'The assigned interviewer’s personal scorecard link',
} as const;
export type Placeholder = keyof typeof PLACEHOLDERS;

export interface OutreachTemplate {
  id: string;
  name: string;
  channel: "whatsapp" | "email";
  /** WhatsApp: the AiSensy campaign of the Meta-approved template. */
  campaign?: string;
  /** WhatsApp: the template's {{1}}, {{2}}, … in order. */
  params?: Placeholder[];
  /** Email: the subject, with placeholders. */
  subject?: string;
  buttonLabel?: string;
  /** Email: the text sent. WhatsApp: what the approved template says (the preview), with placeholders. */
  body: string;
}

const SCORECARD_PARAMETERS: readonly Placeholder[] = ['first_name', 'full_name', 'candidate_name', 'role', 'round', 'interview_time', 'company', 'scorecard_link'];
export function isScorecardWhatsAppTemplate(template: OutreachTemplate): template is OutreachTemplate & { campaign: string } {
  return template.channel === 'whatsapp' && !!template.campaign && !!template.params?.includes('scorecard_link')
    && template.params.every(param => SCORECARD_PARAMETERS.includes(param));
}

const BASE_TEMPLATES: OutreachTemplate[] = [
  {
    id: "wa_job_opening",
    name: "Job opening, with the application form",
    channel: "whatsapp",
    campaign: "hr_candidate_job_opening_v2",
    params: ["first_name", "role", "location", "application_link"],
    body: "Hello {{first_name}},\n\nWe at Autopilot Offices found your profile a good fit for the {{role}} role in {{location}}.\n\nIf you are interested, please apply here: {{application_link}}\n\nKnow someone who might be interested? Open the link and tap Refer someone to get a link you can share.\n\nAutopilot Offices Recruitment Team",
  },
  {
    id: "email_job_opening",
    name: "Job opening, with the application form",
    channel: "email",
    subject: "{{role}} at {{company}}, {{location}}",
    body: "Hello {{first_name}},\n\nWe came across your profile and think you could be a good fit for the {{role}} role at {{company}} in {{location}}.\n\nIf you are interested, please fill in this short application form (about three minutes): {{application_link}}\n\nWe look forward to hearing from you.\n\nRegards,\n{{recruiter_name}}\n{{company}} Recruitment Team",
  },
];

/** Owner 2026-11-24: the screening, interview and rejection templates (added to saved settings that predate them). */
export const FLOW_TEMPLATES: OutreachTemplate[] = [
  {
    id: "wa_screening",
    name: "Screening questions",
    channel: "whatsapp",
    campaign: "hr_candidate_screening_v1",
    params: ["first_name", "recruiter_name", "company", "role", "location", "screening_link"],
    body: "Hello {{first_name}},\n\nThis is {{recruiter_name}} from the {{company}} HR team. We have considered your profile for the {{role}} role in {{location}}.\n\nIf you are interested, please answer a few quick questions here: {{screening_link}}\n\nWe will also call you shortly.",
  },
  {
    id: "wa_interview_invite",
    name: "Interview invite",
    channel: "whatsapp",
    campaign: "hr_candidate_interview_invite_v3",
    params: ["first_name", "role", "company", "interview_time", "interview_page"],
    body: "Hello {{first_name}},\n\nYour interview for the {{role}} role at {{company}} is on {{interview_time}}.\n\nThe job description, our company profile, the interview guidelines and how to join are here: {{interview_page}}\n\nPlease confirm on the same page that you will attend.",
  },
  {
    id: "wa_interview_reminder",
    name: "Interview reminder",
    channel: "whatsapp",
    campaign: "hr_candidate_interview_reminder_v2",
    params: ["first_name", "interview_time", "guidelines", "interview_page"],
    body: "Hello {{first_name}},\n\nThis is a reminder of your interview on {{interview_time}}.\n\n{{guidelines}}\n\nPlease review the interview details and confirm your attendance here: {{interview_page}}",
  },
  {
    id: "email_rejection",
    name: "Soft rejection",
    channel: "email",
    subject: "Your application for {{role}} at {{company}}",
    body: "Dear {{first_name}},\n\nThank you for your interest in the {{role}} role at {{company}}, and for the time you gave us.\n\nAfter careful consideration, we will not be moving forward with your application for this position. It was not an easy decision.\n\nWe will keep your profile with us and reach out if a role that suits you opens up.\n\nWe wish you the very best.\n\nWarm regards,\n{{recruiter_name}}\n{{company}} Recruitment Team",
  },
];
/** Owner 2026-11-24 ("complete all the remaining phases"): the assignment, documents and LOI templates. */
export const OFFER_TEMPLATES: OutreachTemplate[] = [
  {
    id: "wa_assignment",
    name: "Assignment",
    channel: "whatsapp",
    campaign: "hr_candidate_assignment_v1",
    params: ["first_name", "role", "company", "assignment_title", "due_date", "assignment_link"],
    body: "Hello {{first_name}},\n\nThank you for your time so far on the {{role}} role at {{company}}. The next step is an assignment: {{assignment_title}}.\n\nPlease submit it by {{due_date}}. The brief, the files and where to submit are here: {{assignment_link}}",
  },
  {
    id: "wa_documents",
    name: "Documents to upload",
    channel: "whatsapp",
    campaign: "hr_candidate_documents_v1",
    params: ["first_name", "role", "company", "documents_link"],
    body: "Hello {{first_name}},\n\nCongratulations on being selected for the {{role}} role at {{company}}.\n\nTo prepare your offer, please upload your documents (such as your latest salary slips) here: {{documents_link}}",
  },
  {
    id: "wa_loi",
    name: "Letter of intent",
    channel: "whatsapp",
    campaign: "hr_candidate_loi_v1",
    params: ["first_name", "role", "company", "loi_link"],
    body: "Hello {{first_name}},\n\nYour letter of intent for the {{role}} role at {{company}}, with your salary breakup, is ready.\n\nPlease read it and accept or decline here: {{loi_link}}",
  },
];

export const SELECTION_EMAIL: OutreachTemplate = {
  id: "email_selection",
  name: "Selection update",
  channel: "email",
  subject: "Your application for {{role}} at {{company}}",
  body: "Hello {{first_name}},\n\nThank you for your time so far. We are pleased to let you know that you are moving forward in the recruitment process for the {{role}} role at {{company}}. Our recruitment team will share the next steps with you.\n\nRegards,\n{{company}} Recruitment Team",
};

const CANDIDATE_APPROVAL_WHATSAPP: OutreachTemplate = {
  id: 'wa_candidate_approval', name: 'Candidate approval request', channel: 'whatsapp', campaign: 'hr_candidate_approval_v1',
  params: ['first_name', 'candidate_name', 'role', 'approval_link'],
  body: 'Hi {{first_name}},\n\nPlease review the approval request for {{candidate_name}} for the {{role}} position. You can approve, reject, or request changes.\n\nReview the request: {{approval_link}}\n\nThank you,\nRecruitment Team',
};

export function stageNotification(stage: StageDef, whatsappSupported: boolean, rejectionEmailTemplateId: string | null): StageNotification | null {
  const selected = isSelectionStage(stage);
  const whatsapp = whatsappSupported && (stage.whatsapp || selected);
  const emailTemplateId = stage.kind === "rejected"
    ? rejectionEmailTemplateId || null
    : selected || (stage.kind === "progress" && stage.whatsapp) ? SELECTION_EMAIL.id : null;
  return whatsapp || emailTemplateId ? { whatsapp, emailTemplateId } : null;
}

export const APPLICATION_REMINDER_EMAIL: OutreachTemplate = {
  id: 'email_application_reminder', name: 'Overdue application reminder to HR', channel: 'email',
  subject: 'Application overdue', body: '{{full_name}} · {{role}}',
};
// Previously saved copies of the shipped email text can adopt updates while preserving HR's edits.
const previousEventCopy = new Map<string, { subject: string; body: string }>([
  ['email_joining_instructions', { subject: 'Joining instructions for {{role}}', body: 'Hello {{first_name}}, please join on {{joining_date}} at {{joining_venue}}. Your contact is {{recruiter_name}}: {{recruiter_contact}}.' }],
  ['email_screening', { subject: 'Screening questions for {{role}}', body: 'Hello {{first_name}}, please complete the screening questions for {{role}}: {{screening_link}}' }],
]);
export const EVENT_TEMPLATES:OutreachTemplate[]=[
 APPLICATION_REMINDER_EMAIL,
 {id:'wa_prejoining',name:'Pre-joining contact (manual)',channel:'whatsapp',campaign:'hr_candidate_prejoining_v1',params:['first_name','role','joining_date','recruiter_name','recruiter_contact'],body:'Hello {{first_name}}, checking in before you join as {{role}} on {{joining_date}}. Please contact {{recruiter_name}} at {{recruiter_contact}} if you need help.'},
 {id:'email_joining_instructions',name:'Joining instructions (manual)',channel:'email',subject:'Joining instructions for {{role}} at {{company}}',body:'Dear {{first_name}},\n\nWe look forward to welcoming you to {{company}} as {{role}}. Please report to {{joining_venue}} on {{joining_date}}.\n\nIf you have questions before your first day, please contact {{recruiter_name}} at {{recruiter_contact}}.\n\nRegards,\n{{company}} Recruitment Team'},
 {id:'email_screening',name:'Screening questions',channel:'email',subject:'Next step in your application for {{role}}',buttonLabel:'Complete screening questions',body:'Dear {{first_name}},\n\nThank you for your interest in the {{role}} position at {{company}}. Please complete the screening questions so our team can review your application.\n\nRegards,\n{{company}} Recruitment Team'},
 {
   id: 'wa_interview_scorecard',
   name: 'Interview scorecard',
   channel: 'whatsapp',
   campaign: 'hr_interview_scorecard_v1',
   params: ['first_name', 'round', 'role', 'scorecard_link'],
   body: `Hello {{first_name}},

Thank you for conducting the {{round}} interview for the {{role}} role. Please complete and submit your evaluation using the scorecard link below.

{{scorecard_link}}

Please sign in with the FMS account assigned to this interview.

Thank you,
Recruitment Team`,
 },
 ...(['interview_invite','interview_reminder','interview_rescheduled','interview_cancelled','offer_reminder'] as const).flatMap(event=>{
 const body=event==='offer_reminder'?'Hello {{first_name}}, please respond to your offer for {{role}} at {{company}}: {{loi_link}}':event==='interview_cancelled'?'Hello {{first_name}}, your {{round}} interview for {{role}} has been cancelled. Our recruiter will contact you.':'Hello {{first_name}}, '+(event==='interview_rescheduled'?'your interview has been rescheduled. ':'')+'Your {{round}} interview for {{role}} is on {{interview_time}}. Details: {{interview_page}}';
 previousEventCopy.set(`email_${event}`, {subject: event === 'offer_reminder' ? 'Your offer for {{role}}' : 'Interview update: {{role}}', body});
 const title = {interview_invite:'Interview invitation',interview_reminder:'Interview reminder',interview_rescheduled:'Updated interview time',interview_cancelled:'Interview cancelled',offer_reminder:'Your offer response is requested'}[event];
 const message = event === 'offer_reminder' ? 'Please review your letter of intent and compensation details for the {{role}} position, then record your response on your offer page.'
   : event === 'interview_cancelled' ? 'Your {{round}} interview for the {{role}} position has been cancelled. Our recruitment team will contact you about the next steps.'
   : (event === 'interview_rescheduled' ? 'Your {{round}} interview for the {{role}} position has been rescheduled to {{interview_time}}.' : 'Your {{round}} interview for the {{role}} position is scheduled for {{interview_time}}.') + ' Please review the meeting details and confirm your attendance on your interview page.';
 return [{id:`email_${event}`,name:title,channel:'email' as const,subject:`${title} — {{role}} at {{company}}`,body:`Dear {{first_name}},\n\n${message}\n\nRegards,\n{{company}} Recruitment Team`},
 ...(['interview_rescheduled','interview_cancelled','offer_reminder'].includes(event)?[{id:`wa_${event}`,name:event.replaceAll('_',' '),channel:'whatsapp' as const,campaign:`hr_candidate_${event}_v1`,params:(event==='offer_reminder'?['first_name','role','company','loi_link']:event==='interview_cancelled'?['first_name','role']:['first_name','role','interview_time','interview_page']) as Placeholder[],body:event==='interview_rescheduled'?'Hello {{first_name}},\n\nYour interview for the {{role}} role has been rescheduled to {{interview_time}}.\n\nPlease check the updated details and confirm your attendance here: {{interview_page}}':event==='interview_cancelled'?'Hello {{first_name}},\n\nYour interview for the {{role}} role has been cancelled.\n\nOur recruiter will contact you.':event==='offer_reminder'?'Hello {{first_name}},\n\nThis is a reminder to review your offer for the {{role}} role at {{company}}.\n\nPlease review your letter of intent and salary details, and submit your acceptance or decline using the link below:\n{{loi_link}}\n\nPlease contact our recruitment team if you need any clarification.\n\nRegards,\n{{company}} Recruitment Team':body}]:[])];
 })];
const workflowEvents = [
  'panel_invite', 'panel_cancelled', 'panel_rescheduled', 'panel_reminder', 'interview_outcome', 'interview_escalation',
  'scorecard_request', 'scorecard_overdue', 'scorecard_reminder', 'rsvp_declined', 'offer_approval', 'offer_revision',
  'offer_approved', 'offer_declined', 'offer_accepted', 'onboarding_ready', 'joining_dropped', 'offer_approval_overdue',
  'release_escalation', 'release_reminder', 'offer_unanswered', 'joining_followup', 'contact_escalation', 'contact_overdue',
  'joining_soon', 'joining_confirm', 'recruiter_assigned', 'integration_alert',
  ...['awaiting', 'reminder_24', 'reminder_48', 'decided', 'director_informed', 'approval_sla', 'escalation_72',
    'department_head', 'role_opened', 'still_needed', 'raised', 'decided_fyi', 'hold_15', 'hold_20', 'hold_25', 'unassigned_48'].map(kind => `request_${kind}`),
  ...['ageing_director', 'jd_posting', 'first_profiles', 'round_scheduling', 'screening', 'shortlist', 'selection',
    'ageing_weekly', 'recruiter_daily'].map(kind => `followup_${kind}`),
  'stakeholder_update', 'onboarding_checklist', 'assessment',
];
export const WORKFLOW_EMAILS: OutreachTemplate[] = workflowEvents.map(event => ({
  id: `email_${event}`, name: event.replaceAll('_', ' '), channel: 'email', subject: '{{event_subject}}', body: '{{event_details}}',
}));
function emailTemplate(id: string, name: string, subject: string, body: string, buttonLabel: string): OutreachTemplate {
  return { id: `email_${id}`, name, channel: 'email', subject, body, buttonLabel };
}
WORKFLOW_EMAILS.push(
  emailTemplate('channel_fallback', 'Recruitment update by email', 'Update on your {{role}} application at {{company}}',
    '{{event_details}}\n\nRegards,\n{{company}} Recruitment Team', ''),
  emailTemplate('mailbox_message', 'Recruitment correspondence', 'Recruitment correspondence from {{company}}',
    'Dear {{first_name}},\n\n\n\nRegards,\n{{company}} Recruitment Team', 'Reply to recruitment'),
  emailTemplate('candidate_approval', 'Candidate approval request', 'Approval requested for {{candidate_name}} — {{role}}',
    'Dear {{reviewer_name}},\n\n{{recruiter_name}} has requested your review of {{candidate_name}} for the {{role}} position.\n\n{{event_details}}\n\nPlease review the candidate and select Approve, Request changes, or Reject. Your decision will be recorded on the candidate’s profile.', 'Review candidate'),
  emailTemplate('test_approval', 'Test candidate approval', 'Test approval for {{candidate_name}} — {{role}}',
    'Dear {{reviewer_name}},\n\n{{recruiter_name}} has invited you to test the approval for {{candidate_name}} for the {{role}} position.\n\n{{event_details}}\n\nPlease review the details and record your decision.', 'Review test candidate'),
  emailTemplate('approval_response', 'Candidate review outcome', '{{decision}} — {{candidate_name}} · {{role}}',
    'Dear {{reviewer_name}},\n\n{{decision}} for {{candidate_name}}, who is being considered for {{role}}.\n\n{{event_details}}\n\nOpen the recruitment record to review the response and next steps.', 'Open candidate record'),
  emailTemplate('salary_discussion', 'Salary discussion invitation', 'Salary discussion for {{role}} — {{company}}',
    'Dear {{candidate_name}},\n\nWe have scheduled your salary discussion for the {{role}} position on {{interview_time}}. Please review the proposed salary annexure before joining the meeting.', 'View salary annexure and join the meeting'),
  emailTemplate('loi', 'Letter of intent', 'Letter of intent for {{candidate_name}} — {{role}}',
    'Dear {{candidate_name}},\n\nPlease review your letter of intent for the {{role}} position at {{company}}, together with the compensation details below. Please record your response on your offer page.\n\n{{event_details}}', 'Accept or decline'),
  emailTemplate('final_offer', 'Final offer letter', 'Offer letter for {{role}}',
    'Dear {{candidate_name}},\n\nPlease find your offer letter for the {{role}} position at {{company}} attached. Please contact the recruitment team if you have any questions.\n\nRegards,\n{{company}} Recruitment Team', 'View offer'),
);
export const DEFAULT_TEMPLATES: OutreachTemplate[] = [...BASE_TEMPLATES, ...FLOW_TEMPLATES, ...OFFER_TEMPLATES, CANDIDATE_APPROVAL_WHATSAPP, SELECTION_EMAIL,...EVENT_TEMPLATES, ...WORKFLOW_EMAILS];

// Assignments, documents and offers (owner 2026-11-24) ---------------------------------------------------------------------

/** One ready-made assignment (meeting: "standard assignment templates per department"). */
export const MAX_BRIEF_BYTES = 4 * 1024 * 1024;
export const BriefAttachmentSchema = z.object({
  key: z.string().regex(/^[a-f0-9]{64}\.(?:pdf|docx?)$/),
  name: z.string().trim().min(1).max(180).regex(/^[^/\\\x00-\x1f\x7f]+\.(?:pdf|docx?)$/i),
}).refine(({ key, name }) => key.split(".").pop() === name.toLowerCase().split(".").pop(), "The attachment name must match its file type.");
export type BriefAttachment = z.infer<typeof BriefAttachmentSchema>;

export interface AssignmentTemplate { id: string; name: string; department: string; title: string; brief: string; guidelines: string; driveLink: string; attachment?: BriefAttachment | null; dueDays: number }
export interface AssignmentConfig { whatsappTemplateId: string; defaultDueDays: number; library: AssignmentTemplate[] }
export const DEFAULT_ASSIGNMENT: AssignmentConfig = {
  whatsappTemplateId: "wa_assignment",
  defaultDueDays: 3,
  library: [],
};

export interface DocumentsConfig { whatsappTemplateId: string; items: string[] }
export const DEFAULT_DOCUMENTS: DocumentsConfig = {
  whatsappTemplateId: "wa_documents",
  items: ["Last 3 months' salary slips", "Current offer or appointment letter", "Latest bank statement showing salary credit (optional)", "PAN card", "Aadhaar card"],
};

/** The salary breakup's rows (₹ per month, except benefits per year) and who approves the annexure. */
export interface OfferConfig {
  /** The hiring manager (who raised the request) approves the annexure first (meeting: "annexure approval by management"). */
  hiringManagerApproves: boolean;
  /** The Director approves every annexure, not only those above the band. */
  directorAlways: boolean;
  loiTemplateId: string;
  earnings: string[];
  deductions: string[];
  benefits: string[];
}
export const DEFAULT_OFFER: OfferConfig = {
  hiringManagerApproves: false,
  directorAlways: false,
  loiTemplateId: "wa_loi",
  earnings: ["Basic", "HRA", "Special allowance", "Conveyance", "Other allowances"],
  deductions: ["Employee PF", "Professional tax", "TDS (estimated)"],
  benefits: ["Employer PF", "Gratuity", "Medical insurance", "Performance bonus"],
};

// Screening and interviews (owner 2026-11-24) -----------------------------------------------------------------------------

/** "When a candidate moves to screening, a WhatsApp message with the screening questions should go out" (23 Nov meeting). */
export interface ScreeningConfig {
  enabled: boolean;
  /** The pipeline stage that sends the questions. */
  stageKey: string;
  /** Where people go when they do not answer in time ("" = stay where they are). */
  noResponseStageKey: string;
  whatsappTemplateId: string;
  /** No answer this long after the questions went: "No response" (chasers go at 24 h and 48 h). */
  noResponseAfterHours: number;
  intro: string;
  /** The questions (the same kinds as the application form; an answer can fill the record). */
  fields: ApplicationField[];
  /**
   * Owner 2026-11-25: the most questions a candidate is asked, the standard ones included, when a position has its own
   * (drafted by the AI from the JD). Candidates answer on a phone; a long form loses them.
   */
  maxQuestions: number;
}
export const DEFAULT_SCREENING: ScreeningConfig = {
  enabled: false,
  stageKey: "screening_pending",
  noResponseStageKey: "not_responding",
  whatsappTemplateId: "wa_screening",
  noResponseAfterHours: 72,
  intro: "A few quick questions before our call. It takes about two minutes.",
  maxQuestions: 25,
  fields: [
    { id: "total_exp", label: "Total experience (years)", type: "number", required: true, target: "totalExpYears" },
    { id: "relevant_exp", label: "Experience relevant to this role (years)", type: "number", required: false, target: "relevantExpYears" },
    { id: "city", label: "Current city", type: "text", required: true, target: "location" },
    { id: "preferred_locations", label: "Locations you can work from", type: "text", required: false, help: "Separate them with commas", target: "preferredLocations" },
    { id: "notice", label: "Notice period (days)", type: "number", required: true, help: "0 if you can join now", target: "noticePeriodDays" },
    { id: "current_salary", label: "Current in-hand salary (₹ per month)", type: "number", required: false, target: "currentInhand" },
    { id: "expected_salary", label: "Expected in-hand salary (₹ per month)", type: "number", required: true, target: "expectedInhand" },
    { id: "reason", label: "Why are you looking for a change?", type: "textarea", required: true, target: null },
  ],
};

export interface InterviewConfig {
  /** The WhatsApp invite and reminder ("" = none on WhatsApp). */
  inviteTemplateId: string;
  reminderTemplateId: string;
  scorecardTemplateId: string;
  guidelinesOnline: string[];
  guidelinesInPerson: string[];
}
export const DEFAULT_INTERVIEW: InterviewConfig = {
  inviteTemplateId: "wa_interview_invite",
  reminderTemplateId: "wa_interview_reminder",
  scorecardTemplateId: "",
  guidelinesOnline: [
    "Use earphones",
    "Sit in a quiet place with good light and a steady internet connection",
    "Dress formally",
    "Read the job description and our company profile before the interview",
    "Join 5 minutes early",
  ],
  guidelinesInPerson: [
    "Dress formally and be well groomed",
    "Carry a printed copy of your resume and a photo ID",
    "Read the job description and our company profile before the interview",
    "Arrive 10 minutes early",
  ],
};

// Automatic outreach when a hiring request is approved ----------------------------------------------------------------------

export interface AutoOutreachConfig {
  enabled: boolean;
  whatsappTemplateId: string | null;
  emailTemplateId: string | null;
  /** Only people whose city (or preferred locations) matches the role's location. */
  matchLocation: boolean;
  /** At most this many people per approved request. */
  maxPerRequest: number;
  /** Leave out anyone messaged about a job in the last N days. */
  skipContactedDays: number;
}
export const DEFAULT_AUTO: AutoOutreachConfig = { enabled: false, whatsappTemplateId: "wa_job_opening", emailTemplateId: "email_job_opening", matchLocation: true, maxPerRequest: 50, skipContactedDays: 30 };

export const DEFAULT_RECRUITMENT_DEADLINES = {
  requisitionApproval: 3, screening: 2, shortlist: 3, feedback: 2, selection: 2, offerApproval: 2, offerRelease: 1, jdPosting: 2, firstProfiles: 5, vacancyEscalation: 45,
};

export const DEFAULT_REQUISITION_TIMING = {
  firstReminderHours: 24, secondReminderHours: 48, escalationHours: 72, hodDecisionHours: 48,
  firstHoldDays: 15, secondHoldDays: 20, holdEscalationDays: 25, unassignedHours: 48, offerReminderHours: 24, releaseEscalationDays:2, contactEscalationDays:10, contactReminderDays:7, candidateOfferReminderHours:24, offerResponseEscalationDays:4, scorecardFirstReminderHours:24, scorecardEscalationHours:72, screeningFirstReminderHours:24, screeningSecondReminderHours:48, interviewReminderHours:24, interviewFinalReminderHours:2, interviewMarkHours:1, interviewMarkEscalationHours:24,
};
export const DEFAULT_SOURCES: Record<string, string> = { ...SOURCE_KIND_LABELS };

export interface HeadcountPlan {
  enabled: boolean;
  activatedAt: string | null;
  entries: { role: string; department: string; location: string; openings: number }[];
}
export const DEFAULT_HEADCOUNT_PLAN: HeadcountPlan = { enabled: false, activatedAt: null, entries: [] };

export interface OutreachSettings {
  headcountPlan: HeadcountPlan;
  sources: Record<string, string>;
  postingChannels: Record<string, string>;
  holidays: string[];
  requisitionTiming: typeof DEFAULT_REQUISITION_TIMING;
  companyName: string;
  companyAbout: string;
  /** Owner 2026-11-24: the company profile link HR sets ({{company_profile}}; shown on the interview page). "" = none yet. */
  companyProfileUrl: string;
  applicationForm: ApplicationFormConfig;
  templates: OutreachTemplate[];
  auto: AutoOutreachConfig;
  screening: ScreeningConfig;
  interview: InterviewConfig;
  /** Owner 2026-11-24: the email offered after a move to a rejected stage ("" = none). */
  rejectionEmailTemplateId: string;
  assignment: AssignmentConfig;
  documents: DocumentsConfig;
  offer: OfferConfig;
  deadlines: typeof DEFAULT_RECRUITMENT_DEADLINES;
}
export const DEFAULT_OUTREACH: OutreachSettings = {
  companyName: "Autopilot Offices", companyAbout: "", companyProfileUrl: "", applicationForm: DEFAULT_APPLICATION_FORM, templates: DEFAULT_TEMPLATES, auto: DEFAULT_AUTO,
  screening: DEFAULT_SCREENING, interview: DEFAULT_INTERVIEW, rejectionEmailTemplateId: "email_rejection",
  assignment: DEFAULT_ASSIGNMENT, documents: DEFAULT_DOCUMENTS, offer: DEFAULT_OFFER,
  deadlines: DEFAULT_RECRUITMENT_DEADLINES,
  headcountPlan: DEFAULT_HEADCOUNT_PLAN, sources: DEFAULT_SOURCES, postingChannels: POSTING_CHANNELS, holidays: [], requisitionTiming: DEFAULT_REQUISITION_TIMING,
};

// Validation -----------------------------------------------------------------------------------------------------------

const ID = /^[a-z0-9_]{1,40}$/;
const PLACEHOLDER_KEYS = Object.keys(PLACEHOLDERS) as [Placeholder, ...Placeholder[]];
const TARGET_KEYS = Object.keys(APPLICATION_TARGETS) as [ApplicationTarget, ...ApplicationTarget[]];

export const FieldInput = z.object({
  id: z.string().regex(ID, "Each question needs a short id (letters, numbers, _)."),
  label: z.string().trim().min(1, "Each question needs its text.").max(200),
  type: z.enum(APPLICATION_FIELD_TYPES),
  required: z.boolean(),
  help: z.string().trim().max(200).optional(),
  options: z.array(z.string().trim().max(100)).max(50).transform(options => options.filter(Boolean)).optional(),
  target: z.enum(TARGET_KEYS).nullable().optional(),
});
const FormInput = z.object({
  title: z.string().trim().min(1, "Give the form a title.").max(120),
  intro: z.string().trim().max(1000),
  fields: z.array(FieldInput).min(3).max(40),
  consentText: z.string().trim().min(1, "Keep the consent line: a candidate must agree before applying.").max(1000),
  thanks: z.string().trim().min(1).max(500),
  allowEdits: z.boolean().default(false),
});
const TemplateInput = z.object({
  id: z.string().regex(ID),
  name: z.string().trim().min(1, "Name each template.").max(80),
  channel: z.enum(["whatsapp", "email"]),
  campaign: z.string().trim().max(120).optional(),
  params: z.array(z.enum(PLACEHOLDER_KEYS)).max(10).optional(),
  subject: z.string().trim().max(250).optional(),
  buttonLabel: z.string().trim().max(80).optional(),
  body: z.string().trim().min(1, "Write the message.").max(5000),
});
const AutoInput = z.object({
  enabled: z.boolean(),
  whatsappTemplateId: z.string().regex(ID).nullable(),
  emailTemplateId: z.string().regex(ID).nullable(),
  matchLocation: z.boolean(),
  maxPerRequest: z.number().int().min(1).max(500),
  skipContactedDays: z.number().int().min(0).max(365),
});
const KEY = /^[a-z0-9_]{0,40}$/;
const ScreeningInput = z.object({
  enabled: z.boolean(),
  stageKey: z.string().regex(KEY).min(1, "Pick the stage that sends the screening questions."),
  noResponseStageKey: z.string().regex(KEY),
  whatsappTemplateId: z.string().regex(ID, "Pick the screening WhatsApp template."),
  noResponseAfterHours: z.number().int().min(24, "Give people at least 24 hours to answer.").max(336),
  intro: z.string().trim().max(1000),
  fields: z.array(FieldInput).min(1, "Keep at least one screening question.").max(25),
  maxQuestions: z.number().int().min(5, "Allow at least 5 screening questions.").max(40, "40 screening questions is the most."),
});
const interviewGuidelines = z.array(z.string().trim().max(200)).transform(lines => lines.filter(Boolean)).pipe(z.array(z.string()).max(15));
const InterviewInput = z.object({
  inviteTemplateId: z.string().regex(KEY),
  reminderTemplateId: z.string().regex(KEY),
  scorecardTemplateId: z.string().regex(KEY).default(""),
  guidelinesOnline: interviewGuidelines,
  guidelinesInPerson: interviewGuidelines,
});
const names = (max: number) => z.array(z.string().trim().min(1).max(80)).max(max);
const AssignmentInput = z.object({
  whatsappTemplateId: z.string().regex(KEY),
  defaultDueDays: z.number().int().min(1).max(30),
  library: z.array(z.object({
    id: z.string().regex(ID),
    name: z.string().trim().min(1, "Name each assignment template.").max(80),
    department: z.string().trim().max(80),
    title: z.string().trim().min(1, "Give each assignment a title.").max(150),
    brief: z.string().trim().min(1, "Write each assignment's brief.").max(5000),
    guidelines: z.string().trim().max(2000),
    attachment: BriefAttachmentSchema.nullish(),
    driveLink: z.string().trim().max(500).refine((v) => v === "" || /^https?:\/\/\S+$/i.test(v), "An assignment's file link must start with https://."),
    dueDays: z.number().int().min(1).max(30),
  })).max(40),
});
const DocumentsInput = z.object({ whatsappTemplateId: z.string().regex(KEY), items: z.array(z.string().trim().min(1).max(120)).min(1, "Keep at least one document to ask for.").max(20) });
const OfferInput = z.object({
  hiringManagerApproves: z.boolean(),
  directorAlways: z.boolean(),
  loiTemplateId: z.string().regex(KEY),
  earnings: names(15).min(1, "Keep at least one earning in the salary breakup."),
  deductions: names(15),
  benefits: names(15),
});
const deadline = z.number().int().min(1).max(365);
const DeadlinesInput = z.object({
  requisitionApproval: deadline.default(3),
  screening: deadline, shortlist: deadline.min(2), feedback: deadline, selection: deadline,
  offerApproval: deadline, offerRelease: deadline, jdPosting: deadline.default(DEFAULT_RECRUITMENT_DEADLINES.jdPosting), firstProfiles: deadline, vacancyEscalation: deadline,
});
const approvalHours = z.number().int().min(1).max(8760);
const RequisitionTimingInput = z.object({
  releaseEscalationDays:deadline.default(2),contactEscalationDays:deadline.default(10),contactReminderDays:deadline.default(7),candidateOfferReminderHours:approvalHours.default(24),offerResponseEscalationDays:deadline.default(4),scorecardFirstReminderHours:approvalHours.default(24),scorecardEscalationHours:approvalHours.default(72),screeningFirstReminderHours:approvalHours.default(24),screeningSecondReminderHours:approvalHours.default(48),interviewReminderHours:approvalHours.default(24),interviewFinalReminderHours:approvalHours.default(2),interviewMarkHours:approvalHours.default(1),interviewMarkEscalationHours:approvalHours.default(24),
  firstReminderHours: approvalHours, secondReminderHours: approvalHours, escalationHours: approvalHours,
  hodDecisionHours: approvalHours, firstHoldDays: deadline, secondHoldDays: deadline, holdEscalationDays: deadline,
  unassignedHours: approvalHours, offerReminderHours: approvalHours,
}).refine(t => t.firstReminderHours < t.secondReminderHours && t.secondReminderHours < t.escalationHours,
  "Approval reminders must be in order and before escalation.")
  .refine(t => t.firstHoldDays < t.secondHoldDays && t.secondHoldDays < t.holdEscalationDays,
    "Hold reminders must be in order and before escalation.")
 .refine(t=>t.screeningFirstReminderHours<t.screeningSecondReminderHours && t.interviewFinalReminderHours<t.interviewReminderHours && t.interviewMarkHours<t.interviewMarkEscalationHours && t.scorecardFirstReminderHours<t.scorecardEscalationHours,'Reminder timings must be in order and before escalation.');
const HeadcountPlanInput = z.object({
  enabled: z.boolean(), activatedAt: z.iso.datetime().nullable().default(null),
  entries: z.array(z.object({ role: z.string().trim().min(1).max(120), department: z.string().trim().min(1).max(80),
    location: z.string().trim().min(1).max(80), openings: z.number().int().min(0).max(100_000) })).max(200),
}).refine(p => !p.enabled || p.entries.length > 0, "Add the approved hiring openings before enabling the headcount plan.")
  .refine(p => new Set(p.entries.map(e => JSON.stringify([e.role, e.department, e.location].map(v => v.toLowerCase())))).size === p.entries.length,
    "Keep one headcount-plan row per role, department and location.");
export const OutreachSettingsInput = z.object({
  headcountPlan: HeadcountPlanInput.default(DEFAULT_HEADCOUNT_PLAN),
  sources: z.record(z.string().regex(/^[a-z][a-z0-9_]{0,39}$/), z.string().trim().min(1).max(120))
    .refine(s => Object.keys(s).length > 0 && Object.keys(s).length <= 50, "Keep 1 to 50 source categories.")
    .refine(s => new Set(Object.values(s).map(v => v.toLowerCase())).size === Object.keys(s).length, "Source category names must be unique.")
    .default(DEFAULT_SOURCES),
  postingChannels: z.record(z.string().regex(/^[a-z][a-z0-9_]{0,39}$/), z.string().trim().min(1).max(120))
    .refine(s => Object.keys(s).length > 0 && Object.keys(s).length <= 50, "Keep 1 to 50 source categories.")
    .refine(s => new Set(Object.values(s).map(v => v.toLowerCase())).size === Object.keys(s).length, "Source category names must be unique.")
    .default(POSTING_CHANNELS),
  holidays: z.array(z.iso.date()).max(1000).transform(dates => [...new Set(dates)].sort()).default([]),
  requisitionTiming: RequisitionTimingInput.default(DEFAULT_REQUISITION_TIMING),
  companyName: z.string().trim().min(1).max(120),
  companyAbout: z.string().trim().max(2000).default(""),
  companyProfileUrl: z.string().trim().max(500).refine((v) => v === "" || /^https?:\/\/\S+$/i.test(v), "The company profile link must start with https://."),
  applicationForm: FormInput,
  templates: z.array(TemplateInput).max(200),
  auto: AutoInput,
  screening: ScreeningInput,
  interview: InterviewInput,
  rejectionEmailTemplateId: z.string().regex(KEY),
  assignment: AssignmentInput,
  documents: DocumentsInput,
  offer: OfferInput,
  deadlines: DeadlinesInput.default(DEFAULT_RECRUITMENT_DEADLINES),
});

/** The placeholders a text uses ("{{role}}" -> "role"). */
export const placeholdersIn = (text: string): string[] => [...new Set([...text.matchAll(/\{\{\s*([a-z_]+)\s*\}\}/g)].map((m) => m[1]))];

/** Checks a whole settings body; returns it cleaned, or throws with the first problem in plain words. */
export function validateOutreachSettings(body: unknown): OutreachSettings {
  const parsed = OutreachSettingsInput.safeParse(body ?? {});
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new SettingsError(issue?.message && !/^(Invalid|Expected|Required)/.test(issue.message) ? issue.message : `Check ${issue?.path.join(" → ") || "the settings"}.`);
  }
  const s = parsed.data as OutreachSettings;
  const ids = s.applicationForm.fields.map((f) => f.id);
  const dupe = ids.find((id, i) => ids.indexOf(id) !== i);
  if (dupe) throw new SettingsError(`Two questions use the id "${dupe}".`);
  for (const target of REQUIRED_TARGETS) {
    const field = s.applicationForm.fields.find((f) => f.target === target);
    if (!field) throw new SettingsError(`Keep a question for "${APPLICATION_TARGETS[target]}": it is how an application reaches the right person.`);
    if (!field.required) throw new SettingsError(`"${field.label}" must stay required.`);
  }
  const targets = s.applicationForm.fields.map((f) => f.target).filter(Boolean);
  const twice = targets.find((t, i) => targets.indexOf(t) !== i);
  if (twice) throw new SettingsError(`Two questions fill "${APPLICATION_TARGETS[twice as ApplicationTarget]}". Keep one.`);
  for (const f of s.applicationForm.fields) {
    if (hasApplicationChoices(f.type)) {
      if (!f.options?.length) throw new SettingsError(`"${f.label}": add at least one option.`);
      if (new Set(f.options).size !== f.options.length) throw new SettingsError(`"${f.label}": options must be distinct.`);
    }
    if (f.type === "checkbox" && f.target) throw new SettingsError(`"${f.label}": keep multiple answers with the application only.`);
    if (f.target === "resume" && f.type !== "file") throw new SettingsError(`"${f.label}" fills the resume, so it must be a file upload.`);
    if (f.type === "file" && f.target !== "resume") throw new SettingsError(`"${f.label}": only the resume can be a file upload.`);
  }
  if (s.applicationForm.fields.filter((f) => f.type === "file").length > 1) throw new SettingsError("Keep one file upload (the resume).");

  const templateIds = s.templates.map((t) => t.id);
  const sameId = templateIds.find((id, i) => templateIds.indexOf(id) !== i);
  if (sameId) throw new SettingsError(`Two templates use the id "${sameId}".`);
  for (const t of s.templates) {
    const unknown = placeholdersIn(`${t.subject ?? ""} ${t.body}`).find((p) => !(p in PLACEHOLDERS));
    if (unknown) throw new SettingsError(`"${t.name}" uses {{${unknown}}}, which is not a placeholder. Use: ${PLACEHOLDER_KEYS.map((k) => `{{${k}}}`).join(", ")}.`);
    if (t.channel === "whatsapp") {
      if (!t.campaign) throw new SettingsError(`"${t.name}" needs its AiSensy campaign name.`);
      if (!t.params?.length) throw new SettingsError(`"${t.name}": list the template's variables {{1}}, {{2}}, … in order.`);
    } else if (!t.subject) throw new SettingsError(`"${t.name}" needs a subject.`);
  }
  const has = (id: string | null, channel: "whatsapp" | "email") => !id || s.templates.some((t) => t.id === id && t.channel === channel);
  if (!has(s.auto.whatsappTemplateId, "whatsapp")) throw new SettingsError("Automatic outreach points to a WhatsApp template that is not in the list.");
  if (!has(s.auto.emailTemplateId, "email")) throw new SettingsError("Automatic outreach points to an email template that is not in the list.");
  if (s.auto.enabled && !s.auto.whatsappTemplateId && !s.auto.emailTemplateId) throw new SettingsError("Automatic outreach is on: pick a WhatsApp or an email template for it.");

  // Screening: its own questions (no name / email / mobile / file: the person is already known).
  if (s.screening.enabled && !has(s.screening.whatsappTemplateId, "whatsapp")) throw new SettingsError("Screening points to a WhatsApp template that is not in the list.");
  const sIds = s.screening.fields.map((f) => f.id);
  const sDupe = sIds.find((id, i) => sIds.indexOf(id) !== i);
  if (sDupe) throw new SettingsError(`Two screening questions use the id "${sDupe}".`);
  for (const f of s.screening.fields) {
    if (f.type === "file" || f.target === "resume") throw new SettingsError(`Screening question "${f.label}": no file uploads in screening.`);
    if (f.target && REQUIRED_TARGETS.includes(f.target)) throw new SettingsError(`Screening question "${f.label}": the name, email and mobile are already known; ask something else.`);
    if (hasApplicationChoices(f.type) && (!f.options?.length || new Set(f.options).size !== f.options.length)) throw new SettingsError(`"${f.label}": add distinct options.`);
    if (f.type === "checkbox" && f.target) throw new SettingsError(`"${f.label}": keep multiple answers with the screening response only.`);
  }
  const sTargets = s.screening.fields.map((f) => f.target).filter(Boolean);
  const sTwice = sTargets.find((t, i) => sTargets.indexOf(t) !== i);
  if (sTwice) throw new SettingsError(`Two screening questions fill "${APPLICATION_TARGETS[sTwice as ApplicationTarget]}". Keep one.`);
  if (s.screening.noResponseStageKey && s.screening.noResponseStageKey === s.screening.stageKey) throw new SettingsError("The no-response stage must differ from the screening stage.");

  if (!has(s.interview.inviteTemplateId || null, "whatsapp")) throw new SettingsError("The interview invite points to a WhatsApp template that is not in the list.");
  if (!has(s.interview.reminderTemplateId || null, "whatsapp")) throw new SettingsError("The interview reminder points to a WhatsApp template that is not in the list.");
  if (s.interview.scorecardTemplateId && !s.templates.filter(isScorecardWhatsAppTemplate).some(t => t.id === s.interview.scorecardTemplateId)) {
    throw new SettingsError("Choose a WhatsApp campaign with the scorecard_link parameter and supported interview fields.");
  }
  if (!has(s.rejectionEmailTemplateId || null, "email")) throw new SettingsError("The rejection email points to an email template that is not in the list.");
  if (!has(s.assignment.whatsappTemplateId || null, "whatsapp")) throw new SettingsError("Assignments point to a WhatsApp template that is not in the list.");
  if (!has(s.offer.loiTemplateId || null, "whatsapp")) throw new SettingsError("The letter of intent points to a WhatsApp template that is not in the list.");
  const aIds = s.assignment.library.map((a) => a.id);
  const aDupe = aIds.find((id, i) => aIds.indexOf(id) !== i);
  if (aDupe) throw new SettingsError(`Two assignment templates use the id "${aDupe}".`);
  return s;
}

export class SettingsError extends Error {}

/**
 * The saved settings, or the defaults for anything missing or no longer valid (never throws). Settings saved before
 * screening and interviews existed (owner 2026-11-24) get their templates and defaults added, so nothing HR saved is lost.
 */
export function toOutreachSettings(raw: unknown): OutreachSettings {
  if (!raw || typeof raw !== "object") return DEFAULT_OUTREACH;
  const r = raw as Partial<OutreachSettings>;
  const saved = Array.isArray(r.templates) ? r.templates.map(t => {
    const old = previousEventCopy.get(t?.id);
    if (!old || t.channel !== 'email') return t;
    const current = EVENT_TEMPLATES.find(event => event.id === t.id)!;
    return { ...t, subject: t.subject === old.subject ? current.subject : t.subject,
      body: t.body === old.body ? current.body : t.body,
      ...(t.buttonLabel == null && current.buttonLabel != null ? { buttonLabel: current.buttonLabel } : {}) };
  }) : null;
  // Restore the screening template removed by the internal-only version; sending remains opt-in.
  const added = [...WORKFLOW_EMAILS, CANDIDATE_APPROVAL_WHATSAPP, ...EVENT_TEMPLATES,...FLOW_TEMPLATES.filter(t => r.screening === undefined || t.id === "wa_screening"), ...(r.assignment === undefined ? OFFER_TEMPLATES : [])];
  const templates = saved ? [...saved, ...added.filter((t) => !saved.some((x) => x.id === t.id))] : DEFAULT_TEMPLATES;
  try {
    return validateOutreachSettings({
      headcountPlan: r.headcountPlan ?? DEFAULT_HEADCOUNT_PLAN,
      sources: r.sources ?? DEFAULT_SOURCES, postingChannels: r.postingChannels ?? POSTING_CHANNELS, holidays: r.holidays ?? [],
      requisitionTiming: { ...DEFAULT_REQUISITION_TIMING, ...(r.requisitionTiming ?? {}) },
      companyName: r.companyName ?? DEFAULT_OUTREACH.companyName,
      companyAbout: r.companyAbout ?? "",
      companyProfileUrl: r.companyProfileUrl ?? "",
      applicationForm: r.applicationForm ?? DEFAULT_APPLICATION_FORM,
      templates,
      auto: { ...DEFAULT_AUTO, ...(r.auto ?? {}) },
      screening: { ...DEFAULT_SCREENING, ...(r.screening ?? {}) },
      interview: { ...DEFAULT_INTERVIEW, ...(r.interview ?? {}) },
      rejectionEmailTemplateId: r.rejectionEmailTemplateId ?? DEFAULT_OUTREACH.rejectionEmailTemplateId,
      assignment: { ...DEFAULT_ASSIGNMENT, ...(r.assignment ?? {}) },
      documents: { ...DEFAULT_DOCUMENTS, ...(r.documents ?? {}) },
      offer: { ...DEFAULT_OFFER, ...(r.offer ?? {}) },
      deadlines: { ...DEFAULT_RECRUITMENT_DEADLINES, ...(r.deadlines ?? {}) },
    });
  } catch {
    return DEFAULT_OUTREACH;
  }
}

/** The guidelines as one line (WhatsApp refuses line breaks in a parameter): "Use earphones. Dress formally." */
export const guidelinesLine = (list: string[]) => list.map((g) => g.trim().replace(/[.\s]+$/, "")).filter(Boolean).map((g) => `${g}.`).join(" ");

// Filling in the placeholders ------------------------------------------------------------------------------------------

export type PlaceholderValues = Partial<Record<Placeholder, string | null>>;

/** The text with every placeholder filled; `gaps` lists those with no value (a message with gaps is not sent). */
export function fillTemplate(text: string, values: PlaceholderValues): { text: string; gaps: string[] } {
  const gaps = new Set<string>();
  const out = text.replace(/\{\{\s*([a-z_]+)\s*\}\}/g, (_, key: string) => {
    const v = (values as Record<string, string | null | undefined>)[key];
    if (v === undefined || v === null || !String(v).trim()) { gaps.add(key); return `{{${key}}}`; }
    return String(v);
  });
  return { text: out, gaps: [...gaps] };
}

/** A WhatsApp template's parameters in order; WhatsApp refuses line breaks in a parameter, so each is one line. */
export function whatsappParams(t: OutreachTemplate, values: PlaceholderValues): { params: string[]; gaps: string[] } {
  const gaps: string[] = [];
  const params = (t.params ?? []).map((key) => {
    const v = values[key];
    if (v === undefined || v === null || !String(v).trim()) { gaps.push(key); return ""; }
    return String(v).replace(/\s+/g, " ").trim().slice(0, 900);
  });
  return { params, gaps };
}
