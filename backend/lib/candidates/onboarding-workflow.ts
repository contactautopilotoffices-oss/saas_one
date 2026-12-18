import { z } from 'zod';
import type { SupabaseClient } from '@supabase/supabase-js';
import { CandidateActionError } from './records';
import { companyEmail } from './company-email';
import { documentInvite } from './onboarding-documents';
import { escapeReviewText } from './review-page';
import { canContactCandidate } from './candidate-consent';
import { loadRequisitionSites } from './request-form-data';

const field = z.string().trim().max(500);
const hireType = z.enum(['onroll', 'intern', 'contract']);
const months = z.number().int().min(0).max(36);
const days = z.number().int().min(0).max(365);
const link = z.url().refine((s) => new URL(s).protocol === 'https:', 'Use an HTTPS address.');
const pack = z.object({
  kind: z.enum(['policy', 'training']),
  label: field.min(1),
  version: field.min(1),
  mandatory: z.boolean(),
  url: link,
});
const packs = z.array(pack).max(80);
const plan = z.object({ inductionDays: z.tuple([days, days]), packs });
const profile = z.object({
  name: field,
  email: field,
  phone: field,
  dob: z.iso.date().or(z.literal('')),
  gender: field,
  address: field,
  permanentAddress: field,
  role: field,
  department: field,
  location: field,
  site: field,
  manager: z.uuid().or(z.literal('')),
  grade: field,
  employmentType: hireType,
  ctc: field,
  salaryTemplate: field,
  approvalRef: field,
  offerRef: field,
  offerDate: z.iso.date().or(z.literal('')),
  joiningDate: z.iso.date().or(z.literal('')),
  noticeServed: field,
  probationMonths: field,
  requisition: field,
  requisitionType: z.enum(['new', 'replacement']),
  replaces: field,
  source: field,
  pfApplicable: z.boolean(),
}).partial().strict();
const config = z.object({
  noShowDays: days.min(1),
  reviewLeadDays: days.min(1),
  overdueDays: days.min(1),
  ackHours: z.number().int().min(1).max(720),
  checkinDays: z.array(days.min(1)).min(1).max(12).refine((a) => new Set(a).size === a.length),
  reminderHours: z.tuple([z.number().int().positive().max(720), z.number().int().positive().max(1440)])
    .refine(([a, b]) => a < b),
  probationMonths: z.partialRecord(hireType, months),
  gradeRules: z.record(field, z.partialRecord(hireType, months)),
  defaultOutcome: z.enum(['pending_review', 'confirm', 'extend']),
  employeeCodePrefix: z.string().regex(/^[A-Za-z0-9-]{1,12}$/),
  employeeCodeDigits: z.number().int().min(1).max(12),
  medicalTypes: z.array(hireType).max(3),
  inductionDays: z.tuple([days, days]),
  packs,
  departmentPlans: z.record(field, plan),
  letterTemplates: z.object({
    appointment: z.string().max(20000).optional(),
    confirm: z.string().max(20000).optional(),
    extend: z.string().max(20000).optional(),
  }),
  exportUsers: z.array(z.uuid()).max(200),
  verificationEmail: z.email(),
  itOwners: z.array(z.uuid()).max(100),
  adminOwners: z.array(z.uuid()).max(100),
  provisioning: z.record(
    field,
    z.object({ it: z.array(field.min(1)).max(80), admin: z.array(field.min(1)).max(80) }),
  ),
  siteHeads: z.record(z.uuid(), z.uuid()),
  welcomeMessage: z.string().trim().max(4000),
  activationSubject: z.string().trim().max(200),
  activationEmail: z.string().trim().max(8000),
}).partial().strict();
const revision = z.number().int().nonnegative();
export const configureInput = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('settings'), revision, config }),
  z.object({ kind: z.literal('owner'), site: z.uuid(), owner: z.uuid() }),
  z.object({
    kind: z.literal('delegate'),
    owner: z.uuid(),
    delegate: z.uuid(),
    starts: z.iso.date(),
    ends: z.iso.date(),
  }),
  z.object({ kind: z.literal('cutoff'), date: z.iso.date() }),
]);
export const workflowInput = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('intake'),
    id: z.uuid(),
    revision,
    profile,
    decision: z.object({
      kind: z.enum(['different', 'rehire', 'same']),
      matchId: z.uuid().optional(),
      reason: field.min(1),
    }).optional(),
  }),
  z.object({ kind: z.literal('config'), setting: configureInput }),
  z.object({ kind: z.literal('link'), id: z.uuid(), candidate: z.uuid(), reason: field.min(1) }),
  // The onboarding board (Onboarding Task step): documents and assets HR ticks for one candidate, then Finalize.
  z.object({
    kind: z.literal('setup'),
    id: z.uuid(),
    revision,
    input: z.object({
      remove: z.array(z.uuid()).max(40).optional(),
      restore: z.array(z.uuid()).max(40).optional(),
      add: z.array(z.object({
        code: z.enum(['custom', 'photo', 'identity', 'pan', 'education', 'relieving', 'slips', 'bank', 'pf', 'medical']),
        label: z.string().trim().max(120).optional(),
        required: z.boolean().optional(),
      }).strict()).max(20).optional(),
      waive: z.object({ itemId: z.uuid(), reason: field.min(1) }).strict().optional(),
      assets: z.array(z.string().trim().min(1).max(120)).max(40).optional(),
      finalize: z.boolean().optional(),
    }).strict(),
  }),
  z.object({ kind: z.literal('remind'), id: z.uuid(), item: z.uuid().optional() }),
  z.object({ kind: z.literal('activation'), id: z.uuid() }),
  z.object({
    kind: z.literal('command'),
    id: z.uuid(),
    revision,
    input: z.object({
      action: z.enum([
        'resend_link',
        'waive',
        'verification_head',
        'verification_hod',
        'withdraw',
        'date_request',
        'date_decision',
        'no_show',
        'join',
        'buddy',
        'pf_override',
        'task',
        'reschedule',
        'ack_ticket',
        'recommend',
        'hod_review',
        'head_review',
        'save_letter',
        'release_letter',
        'separate',
        'close',
        'reopen',
      ]),
      reason: z.string().trim().max(2000).optional(),
      outcome: field.optional(),
      date: z.iso.date().optional(),
      noResponse: z.boolean().optional(),
      eligible: z.boolean().optional(),
      userId: z.uuid().optional(),
      taskId: z.uuid().optional(),
      concern: z.boolean().optional(),
      body: z.string().max(20000).optional(),
    }).strict(),
  }),
]);

export async function workflowRpc(db: SupabaseClient, name: string, args: Record<string, unknown>) {
  const { data, error } = await db.rpc(name, args);
  if (!error) return data;
  const status: Record<string, number> = {
    P4000: 400,
    P4040: 404,
    P4090: 409,
    '42501': 403,
    '23505': 409,
    '22007': 400,
    '22008': 400,
    '22P02': 400,
    '23514': 400,
  };
  const code = status[error.code];
  throw new CandidateActionError(
    code || 503,
    error.code === '42501'
      ? 'You do not have access to this case or action.'
      : error.code.startsWith('P4')
      ? error.message
      : code === 409
      ? 'The record changed. Refresh and try again.'
      : code === 400
      ? 'Check the fields and dates.'
      : 'The onboarding service is unavailable. Check that all MH2 migrations are applied.',
  );
}

/**
 * The workspace's sites as the requisition form's City → Property choices (active properties with a city),
 * kept to the ones the database already lets this viewer see.
 */
export async function withWorkspaceChoices<T extends { sites?: { id: string }[] }>(
  db: SupabaseClient,
  org: string,
  workspace: T,
) {
  const shown = new Set((workspace.sites ?? []).map((s) => s.id));
  if (!shown.size) return workspace;
  return { ...workspace, sites: (await loadRequisitionSites(db, org)).filter((s) => shown.has(s.id)) };
}

export function workflowCsv(
  rows: unknown[][],
  columns = ['Employee', 'Department', 'Location', 'Planned joining', 'Stage'],
) {
  const cell = (value: unknown) => {
    const s = String(value ?? '');
    return '"' + (/^[\s]*[=+@-]|^[\t\r\n]/.test(s) ? "'" : '') + s.replaceAll('"', '""') + '"';
  };
  return [columns, ...rows].map((row) => row.map(cell).join(',')).join('\r\n');
}

export async function deliverWorkflowNotice(db: SupabaseClient, send = companyEmail) {
  const j = await workflowRpc(db, 'mh2_claim_delivery', {});
  if (!j) return 'empty';
  if (j.done) return 'sent';
  if (j.deferred) return 'deferred';
  let success = false, withheld = false;
  try {
    withheld = Boolean(j.candidate) && !await canContactCandidate(db, j.org, j.candidate);
    if (!withheld) {
      const message = '<p>' + escapeReviewText(j.message) + '</p>' +
        (j.invite ? '<p lang="hi">अपनी जॉइनिंग की तारीख़ की पुष्टि करें या एचआर को संदेश भेजें।</p>' : '');
      const invitation = j.invite
        ? '<p><a href="' + escapeReviewText(documentInvite(j.org, j.caseId, j.recipient)) +
          '">Open your private checklist</a></p>'
        : '';
      await send(db, j.org, j.recipient, j.title, message + invitation);
    }
    success = true;
  } finally {
    await workflowRpc(db, 'mh2_finish_delivery', {
      p_id: j.id,
      p_claim: j.claim,
      p_sent: success,
      p_withheld: withheld,
    });
  }
  return 'sent';
}
