import { canActAtApprovalLevel, candidateRoleFacts } from './access';
import { channelEnabled } from "./hrms-notifications";
import { workflowCopy, workflowEmail, textHtml, type EmailOverride } from './workflow-email';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import type { Actor } from './actions';
import { canContactCandidate, canUseCandidate, candidateConsent } from './candidate-consent';
import type { ApprovalDetails, ApprovalPacket, ApprovalPosition, DeliveryChannels } from './candidate-approval-types';
import { DEFAULT_APPROVAL_FORM, monthlyCtc, salaryHike, type ApprovalCompensation, type ApprovalFormField, type SalaryCtcDraft } from './candidate-approval-types';
import { CANDIDATE_ACCESS_ROLES } from './config';
import { approvedPayIssue, calculateCompensation, CTC_MODES, CTC_REVIEW_ROWS, CTC_ROWS, CTC_SKILLS, CTC_STATES, ctcSnapshot, ctcTotals, type CtcMode } from './ctc-calculator';
import { interviewCalendar } from './flow-message';
import { breakupGroups, DEFAULT_OFFER_LETTER, instantToIst, istText, istToInstant, letterGaps, notifyProfileOfferReviewer, releaseOffer, type FlowDeps } from './hiring';
import type { InterviewDeps } from './interviews';
import { managerReviews } from './interview-plan';
import { parsePhone } from './normalize';
import { fillTemplate, whatsappParams } from './outreach-settings';
import { getPosition, listMemberships } from './positions';
import { CandidateActionError } from './records';
import { loadRecruitmentConfig } from './requisitions';
import { escapeReviewText as esc } from './review-page';
import { stageName } from './stage-list';
import { loadStages } from './stages';

const TABLE = 'recruitment_candidate_approvals';
const columns = 'id, organization_id, member_id, requisition_id, state, details, reviewer_id, reviewer_name, reviewed_at, review_reason, review_expires_at, salary_hash, salary_expires_at, meeting_url, salary_meeting_id, salary_meeting_at, breakup, salary_response, salary_reason, salary_responded_at';
const hash = (token: string) => createHash('sha256').update(token).digest('hex');
const newToken = () => randomBytes(32).toString('base64url');
const validToken = (token: string) => /^[A-Za-z0-9_-]{43}$/.test(token);
type PacketRow = {
  id: string; organization_id: string; member_id: string; requisition_id: string | null; state: ApprovalPacket['state'];
  details: ApprovalDetails & { _form?: ApprovalFormField[]; _compensation?: ApprovalCompensation; _salaryDraft?: SalaryCtcDraft };
  reviewer_id: string | null; reviewer_name: string | null; reviewed_at: string | null; review_reason: string | null; review_expires_at: string;
  salary_hash: string | null; salary_expires_at: string | null; meeting_url: string | null; salary_meeting_id: string | null;
  salary_meeting_at: string | null; breakup: ApprovalPacket['breakup'];
  salary_response: ApprovalPacket['salaryResponse']; salary_reason: string | null; salary_responded_at: string | null;
};

function checked<T>({ data, error }: { data: T; error: { code?: string; message?: string } | null }): T {
  if (error?.code === 'P4201') throw new CandidateActionError(409, error.message ?? 'Refresh and try again.');
  if (error && /salary_meeting|share_salary_meeting/.test(error.message ?? '') && ['42703', '42883', 'PGRST202', 'PGRST204'].includes(error.code ?? '')) {
    throw new CandidateActionError(503, 'Apply the salary meeting database migration to schedule the discussion.');
  }
  if (error && /recruitment_salary_draft_step/.test(error.message ?? '') && ['42883', 'PGRST202'].includes(error.code ?? '')) {
    throw new CandidateActionError(503, 'Apply the recruitment salary drafts migration to use this workflow.');
  }
  if (error?.code === 'PGRST205' || error?.code === 'PGRST202' || error?.code === '42P01') {
    throw new CandidateActionError(503, 'Apply the candidate approval database migration to use this workflow.');
  }
  if (error) throw error;
  return data;
}

async function memberFor(client: SupabaseClient, orgId: string, memberId: string) {
  const member = checked(await client.from('candidate_position_members').select('id, candidate_id, position_id, stage')
    .eq('organization_id', orgId).eq('id', memberId).is('deleted_at', null).maybeSingle());
  if (!member || !canUseCandidate(await candidateConsent(client, orgId, member.candidate_id))) throw new CandidateActionError(404, 'This candidate is unavailable.');
  return member;
}

function formDetails(saved: PacketRow['details']): ApprovalDetails {
  const details = { ...saved };
  delete details._form;
  delete details._compensation;
  delete details._salaryDraft;
  return details;
}

function toPacket(row: PacketRow): ApprovalPacket {
  return { id: row.id, state: row.state, details: formDetails(row.details), compensation: row.details._compensation, salaryDraft: row.details._salaryDraft, reviewer: row.reviewer_name, reviewReason: row.review_reason, reviewedAt: row.reviewed_at,
    meetingUrl: row.meeting_url, meetingAt: row.salary_meeting_at, breakup: row.breakup, salaryResponse: row.salary_response, salaryReason: row.salary_reason, salaryRespondedAt: row.salary_responded_at };
}

type DepartmentHod = { position_id: string; requisition_id: string | null; department: string | null; reviewer_id: string | null; reviewer_name: string | null };

async function departmentHods(client: SupabaseClient, orgId: string, positionIds: string[]): Promise<DepartmentHod[]> {
  return checked(await client.rpc('recruitment_candidate_hods', { p_org: orgId, p_positions: positionIds })) ?? [];
}

function addressedToHod(row: PacketRow, hod: DepartmentHod | undefined) {
  return !!hod?.reviewer_id && hod.reviewer_id === row.reviewer_id && hod.requisition_id === row.requisition_id;
}

const reqColumns = 'id, location, role_title, budget_min_ctc, budget_max_ctc, replacing_name, request_type, reporting_manager, target_joining_date, justification';
export async function candidateApprovalOverview(client: SupabaseClient, orgId: string, candidateId: string): Promise<ApprovalPosition[]> {
  if (!canUseCandidate(await candidateConsent(client, orgId, candidateId))) return [];
  const memberships = await listMemberships(client, orgId, candidateId);
  if (!memberships.length) return [];
  const ids = memberships.map(row => row.position.id);
  const [packets, hods, offers, { stages }] = await Promise.all([
    client.from(TABLE).select(columns).eq('organization_id', orgId).in('member_id', memberships.map(row => row.member.id)).order('created_at', { ascending: false }).order('id', { ascending: false }),
    departmentHods(client, orgId, ids),
    client.from('recruitment_offers').select('id,position_id,status,response_reason,candidate_approval_id,joining_date,final_offer_file_name,final_offer_email_state,final_offer_emailed_at').eq('organization_id', orgId).eq('candidate_id', candidateId)
      .in('position_id', ids).order('created_at', { ascending: false }),
    loadStages(client, orgId),
  ]);
  const packetRows = (checked(packets) ?? []) as unknown as PacketRow[];
  const requestIds = hods.flatMap(hod => hod.requisition_id ? [hod.requisition_id] : []);
  const requestRows = requestIds.length ? checked(await client.from('recruitment_requisitions').select(reqColumns)
    .eq('organization_id', orgId).in('id', requestIds)) ?? [] : [];
  const offerRows = checked(offers) ?? [];
  const replies = packetRows.length ? (checked(await client.from('candidate_actions').select('id,position_id,to_value,remark,created_by_name,created_at')
    .eq('organization_id', orgId).eq('candidate_id', candidateId).in('position_id', ids)
    .contains('meta', { kind: 'candidate_approval' }).in('to_value', ['Candidate approval granted', 'Candidate approval rejected', 'Candidate approval returned for changes', 'Candidate agreed to the proposed salary', 'Candidate requested salary changes'])
    .order('created_at', { ascending: false }).limit(100)) ?? []) : [];
  return Promise.all(memberships.map(async ({ member, position }) => {
    const hod = hods.find(row => row.position_id === position.id);
    const requisition = requestRows.find(r => r.id === hod?.requisition_id);
    const packet = packetRows.find(r => r.member_id === member.id);
    const loi = offerRows.find(r => r.position_id === position.id && r.candidate_approval_id && r.candidate_approval_id === packet?.id)
      ?? offerRows.find(r => r.position_id === position.id);
    const selection = ['salary_pending', 'salary_completed', 'pending_approval'].includes(member.stage) && !packet?.details._salaryDraft
      ? (await managerReviews(client, orgId, position.id)).find(r => r.meta.memberId === member.id && r.meta.reviewStage === 'final_select' && r.meta.decision === 'select') : null;
    // New order: the approval form starts from the salary the candidate accepted in the LOI.
    const pay = packet?.details._salaryDraft ? ctcTotals(packet.details._salaryDraft.lines) : null;
    const joining = loi?.candidate_approval_id && loi.candidate_approval_id === packet?.id ? loi.joining_date as unknown : null;
    const loiJoining = joining instanceof Date ? joining.toISOString().slice(0, 10) : typeof joining === 'string' ? joining.slice(0, 10) : null;
    return { memberId: member.id, positionId: position.id, title: position.title, stage: member.stage, stageName: stageName(stages, member.stage),
      hod: hod?.reviewer_name ?? null, requiresResend: packet?.state === 'pending' && !addressedToHod(packet, hod),
      packet: packet ? toPacket(packet) : null,
      responses: replies.filter(reply => reply.position_id === position.id).map(reply => ({ id: reply.id, message: reply.to_value,
        reason: reply.remark, byName: reply.created_by_name, at: reply.created_at })),
      defaults: { profile: requisition?.role_title ?? position.title, department: hod?.department ?? '', location: requisition?.location ?? position.location ?? '',
        budgetMin: String(requisition?.budget_min_ctc ?? ''), budgetMax: String(requisition?.budget_max_ctc ?? ''),
        replacement: requisition?.replacing_name ?? '', replacementOf: requisition?.replacing_name ?? '', reportingTo: requisition?.reporting_manager ?? '',
        joiningDate: loiJoining ?? requisition?.target_joining_date ?? '', reason: requisition?.justification ?? '', status: stageName(stages, member.stage),
        positionType: requisition?.request_type === 'replacement' ? 'Replacement' : requisition?.request_type === 'new' ? 'New Position' : '',
        proposedCtc: pay ? String(pay.annual) : String(selection?.meta.proposedCtc ?? ''),
        ...(pay ? { joiningCtcMonthly: monthlyCtc(String(pay.annual)), joiningGrossMonthly: String(pay.gross), proposedSalary: String(pay.net) } : {}) },
      loi: loi ? { status: loi.status, reason: loi.response_reason } : null,
      offerLetter: loi?.candidate_approval_id && (loi.status === 'accepted' || loi.final_offer_file_name)
        ? { offerId: loi.id, fileName: loi.final_offer_file_name, emailState: loi.final_offer_email_state, emailedAt: loi.final_offer_emailed_at } : null,
    };
  }));
}

async function people(client: SupabaseClient, ids: string[]) {
  if (!ids.length) return [];
  const rows = checked(await client.from('users').select('id,full_name,email,phone').in('id', [...new Set(ids)]));
  return (rows ?? []).map(row => ({ id: row.id as string, name: (row.full_name || row.email || 'Team member') as string,
    email: row.email as string | null, phone: row.phone as string | null }));
}

const dated = z.iso.date();
const amount = z.string().regex(/^\d{0,10}(?:\.\d{1,2})?$/, 'Use rupees with at most two decimal places.');
const bonusAmount = amount.refine(value => Number(value) <= 1_000_000_000, 'A bonus can be up to ₹1,00,00,00,000.');
const text = z.string().trim().max(2000);
const percentage = z.string().regex(/^-?\d{0,6}(?:\.\d{1,2})?$/, 'Use a percentage with up to two decimal places.');
const detailsSchema = z.object({
  candidateName: text.min(1, 'Enter the candidate name.'), profile: text.min(1, 'Enter the candidate profile.'), department: text, location: text,
  previousSalary: amount, proposedSalary: amount, previousCtc: amount, proposedCtc: amount, budgetMin: amount, budgetMax: amount, vendorFee: amount,
  joiningDate: z.union([dated, z.literal('')]), hiringType: z.enum(['', 'Internal', 'External']), replacement: text, remarks: text,
  serialNumber: z.string().regex(/^\d{0,10}$/).optional(), joiningCtcMonthly: amount.optional(), joiningGrossMonthly: amount.optional(),
  performanceBonus: bonusAmount.optional(), joiningBonus: bonusAmount.optional(),
  percentageHike: percentage.optional(), consultantFees: percentage.refine(value => Number(value) >= 0 && Number(value) <= 100, 'Enter consultant fees from 0% to 100%.').optional(),
  billingAmount: amount.optional(), reportingTo: text.optional(), status: text.optional(), reason: text.optional(),
  positionType: z.enum(['', 'New Position', 'Replacement']).optional(), replacedBy: text.optional(), replacementOf: text.optional(),
  hodNote: text.optional(),
} satisfies Record<keyof ApprovalDetails, z.ZodType>).transform(details => ({
  ...details,
  proposedCtc: details.joiningCtcMonthly !== undefined && Number(details.joiningCtcMonthly) !== Number(monthlyCtc(details.proposedCtc))
    ? (Number(details.joiningCtcMonthly) * 12).toFixed(2) : details.proposedCtc,
})).superRefine((details, ctx) => {
  if (!(Number(details.proposedCtc) > 0)) ctx.addIssue({ code: 'custom', message: 'Enter the Joining CTC Monthly.' });
  const bonuses = Number(details.performanceBonus || 0) + Number(details.joiningBonus || 0);
  if (bonuses > 0 && bonuses >= Number(details.proposedCtc)) ctx.addIssue({ code: 'custom', message: 'The bonuses must be less than the first-year CTC.' });
  if (details.budgetMax && Number(details.budgetMin) > Number(details.budgetMax)) ctx.addIssue({ code: 'custom', message: 'The budget minimum is above the maximum.' });
});
const channelsSchema = z.object({ email: z.boolean(), whatsapp: z.boolean() }).refine(c => c.email || c.whatsapp, 'Select Email or WhatsApp.');
// Owner 2026-12-09: HR can reword the HOD approval email in the preview, for this send only.
const emailTextSchema = z.object({ subject: z.string().trim().min(1, 'Enter the email subject.').max(250),
  body: z.string().trim().min(1, 'Enter the email message.').max(8000) });
const payrollAmount = z.number().min(0).max(1_000_000);
const compensationSchema = z.object({
  skill: z.enum(CTC_SKILLS),
  scenario: z.object({ mode: z.enum(Object.keys(CTC_MODES) as CtcMode[]), target: z.number().min(-1_000_000_000).max(1_000_000_000),
    previousGross: payrollAmount.optional(), previousAnnual: z.number().min(0).max(1_000_000_000).optional(),
    hikePercent: z.number().min(-100).max(10_000).optional(), ctcIncrease: z.number().min(-1_000_000_000).max(1_000_000_000).optional() }),
  inputs: z.object({ state: z.enum(CTC_STATES), basicFloor: payrollAmount.positive(), vda: payrollAmount, pf: z.boolean(), esi: z.enum(['auto', 'off']),
    gender: z.enum(['Male', 'Female', 'Other']).optional(),
    maharashtraExemption: z.boolean(), statutoryBonus: z.boolean(), mediclaim: payrollAmount, payrollMonth: z.number().int().min(1).max(12),
    employeePfOverride: payrollAmount.optional(), employeeEsiOverride: payrollAmount.optional(),
    ptOverride: payrollAmount.optional(), otherDeductions: payrollAmount,
    performanceBonus: z.number().min(0).max(1_000_000_000).optional(), joiningBonus: z.number().min(0).max(1_000_000_000).optional() }),
});
const actions = z.discriminatedUnion('action', [
  z.object({ action: z.literal('request'), details: detailsSchema, channels: channelsSchema, emailText: emailTextSchema.optional() }),
  z.object({ action: z.literal('preview'), details: detailsSchema, channels: channelsSchema, emailText: emailTextSchema.optional() }),
  z.object({ action: z.literal('draft'), draftId: z.uuid().nullish(), compensation: compensationSchema }),
  z.object({ action: z.literal('share'), meetingAt: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/, 'Pick the salary discussion date and time.').optional(),
    draftId: z.uuid().nullish(), breakup: z.record(z.string().max(60), z.number().min(0).max(1_000_000_000)).optional(), email: z.boolean(),
    payrollConfirmed: z.literal(true).optional(),
    payrollReview: z.object({ state: z.enum(CTC_STATES), skill: z.enum(CTC_SKILLS), basicFloor: z.number().positive().max(1_000_000),
      vdaFloor: z.number().min(0).max(1_000_000), confirmed: z.literal(true) }).optional() }),
  z.object({ action: z.literal('loi'), draftId: z.uuid().nullish(), letter: z.string().trim().min(20).max(20_000), joiningDate: dated, channels: channelsSchema, allowDirect: z.boolean().optional() }),
]);

async function step(client: SupabaseClient, member: { id: string }, orgId: string, latest: string | null, action: string, by: Pick<Actor, 'id' | 'name'> | null, values: object) {
  return checked(await client.rpc('recruitment_candidate_step', {
    p_org: orgId, p_member: member.id, p_latest: latest, p_action: action, p_by: by?.id ?? null, p_name: by?.name ?? null, p_values: values,
  })) as string | null;
}

export interface ApprovalWorkflowDeps extends FlowDeps {
  createMeeting?: InterviewDeps['createMeeting'];
  discardMeeting?: (userId: string, meetingId: string) => Promise<unknown>;
}

export async function approvalAction(client: SupabaseClient, orgId: string, by: Actor, body: Record<string, unknown>, deps: ApprovalWorkflowDeps) {
  if (body.action === 'request' && ('target' in body || 'reviewerId' in body)) {
    throw new CandidateActionError(400, 'Candidate approvals go directly to the department HOD. Refresh the profile before sending.');
  }
  const parsed = actions.safeParse(body);
  if (!parsed.success) throw new CandidateActionError(400, parsed.error.issues[0]?.message ?? 'Check the form.');
  const input = parsed.data;
  const member = await memberFor(client, orgId, String(body.memberId));
  const expected = body.latestId == null ? null : String(body.latestId);
  const packet = checked(await client.from(TABLE).select(columns).eq('organization_id', orgId).eq('member_id', member.id)
    .order('created_at', { ascending: false }).order('id', { ascending: false }).limit(1).maybeSingle()) as unknown as PacketRow | null;
  if ((packet?.id ?? null) !== expected) throw new CandidateActionError(409, 'This request changed. Refresh the candidate profile.');
  const salaryDraft = packet?.details._salaryDraft;
  const salaryStep = (action: string, values: object) => client.rpc('recruitment_salary_draft_step', {
    p_org: orgId, p_member: member.id, p_latest: expected, p_action: action, p_by: by.id, p_name: by.name, p_values: values,
  }).then(result => checked(result) as string);
  if (input.action !== 'request' && input.action !== 'preview' && (input.draftId ?? null) !== (salaryDraft?.id ?? null)) {
    throw new CandidateActionError(409, 'The salary draft changed. Reopen it to use the latest version.');
  }
  if (input.action === 'draft') {
    // Owner 2026-12-08: the CTC calculator is open across the salary discussion stages, before any approval.
    const salaryStage = ['salary_pending', 'salary_completed'].includes(member.stage);
    const fresh = !packet || (packet.state !== 'approved' && packet.state !== 'draft');
    if (!salaryStage && !(packet?.state === 'approved' && member.stage === 'approval_granted')) {
      throw new CandidateActionError(409, 'Move the candidate to Salary Discussion Pending to use the CTC calculator.');
    }
    const data = input.compensation;
    const calculation = calculateCompensation(data.scenario, data.inputs, true);
    if (!calculation || calculation.issue || ctcTotals(calculation.lines).annual <= 0) {
      throw new CandidateActionError(400, calculation?.issue || 'Check the salary calculator inputs.');
    }
    const [, state, skill, basic, vda] = CTC_REVIEW_ROWS;
    const draft: SalaryCtcDraft = { ...data, id: randomUUID(), savedAt: (deps.now?.() ?? new Date()).toISOString(),
      lines: { ...calculation.lines, [state]: CTC_STATES.indexOf(data.inputs.state), [skill]: CTC_SKILLS.indexOf(data.skill),
        [basic]: data.inputs.basicFloor, [vda]: data.inputs.vda } };
    await salaryStep('save', { draft, draftId: fresh ? null : input.draftId ?? null, ...(fresh ? { details: await draftDetails(client, orgId, member) } : {}) });
    return { warnings: [], draft };
  }

  const base = deps.appUrl;
  if (!base) throw new CandidateActionError(503, 'Set the app URL before sending recruitment links.');

  if (input.action === 'request' || input.action === 'preview') {
    if (member.stage !== 'pending_approval') throw new CandidateActionError(409, 'Move the candidate to Pending Approval first.');
    const config = await loadRecruitmentConfig(client, orgId);
    const fields = config.candidateApprovalForm ?? DEFAULT_APPROVAL_FORM;
    const proposal = input.details;
    const hike = salaryHike(input.details.previousSalary, proposal.proposedSalary);
    const details = { ...input.details, ...proposal, joiningCtcMonthly: proposal.joiningCtcMonthly || monthlyCtc(proposal.proposedCtc),
      percentageHike: hike === null ? '' : String(Math.round(hike)), replacementOf: input.details.replacementOf ?? input.details.replacement, _form: fields };
    const missing = fields.find(field => field.visible && field.required && !details[field.key]?.trim());
    if (missing) throw new CandidateActionError(400, `Fill in ${missing.label}.`);
    const positionTitle = (await getPosition(client, orgId, member.position_id)).title;
    const context = { candidateName: details.candidateName, positionTitle, details, recruiter: by.name ?? 'Recruitment' };
    const [hod] = await departmentHods(client, orgId, [member.position_id]);
    if (!hod?.department?.trim()) throw new CandidateActionError(409, 'Record the hiring department before sending approval.');
    const reviewer = hod.reviewer_id && (await people(client, [hod.reviewer_id]))[0];
    if (!reviewer) throw new CandidateActionError(409, 'Assign an active department HOD in HR Configs before sending candidate approval.');
    if (input.action === 'preview') {
      // Nothing is saved or sent: the real link is created when HR sends the request.
      const url = `${base}/api/recruitment/candidate-approval/preview`;
      const delivery = approvalDelivery(config.outreach, input.channels, reviewer, url, context, deps, input.emailText);
      const values = approvalValues(config.outreach, reviewer, url, context);
      const linkKept = { ...values, approval_link: '{{approval_link}}', action_link: '{{action_link}}', event_details: '{{event_details}}' };
      const editable = input.emailText ?? workflowCopy(config.outreach, 'email_candidate_approval', linkKept);
      return {
        reviewer: { name: reviewer.name, email: reviewer.email ?? null },
        email: delivery.mail ? { subject: delivery.mail.subject, html: delivery.mail.html, editable: { subject: editable.subject, body: editable.body } } : null,
        whatsapp: delivery.whatsappText === null ? null : { text: delivery.whatsappText },
        page: { details: { ...packet?.details, ...details, _salaryDraft: packet?.details._salaryDraft }, organizationId: orgId },
      };
    }
    const token = newToken();
    const url = `${base}/api/recruitment/candidate-approval/${token}`;
    const deliver = approvalDelivery(config.outreach, input.channels, reviewer, url, context, deps, input.emailText).send;
    await step(client, member, orgId, expected, 'request', by, { hash: hash(token), requisition: hod.requisition_id, reviewer: reviewer.id, details });
    return { warnings: await deliver() };
  }

  if (!packet) throw new CandidateActionError(409, 'Save the salary calculation in the CTC calculator first.');
  const lines = salaryDraft?.lines ?? (input.action === 'share' ? input.breakup : packet.breakup);
  // A draft packet has no approved amounts yet: the LOI carries the calculated salary.
  if (lines && packet.state !== 'draft') {
    const groups = breakupGroups(lines, ctcSnapshot(lines) ? CTC_ROWS : (await loadRecruitmentConfig(client, orgId)).outreach.offer);
    const issue = approvedPayIssue(packet.details, { ...groups, annual: groups.annualCtc });
    if (issue) throw new CandidateActionError(409, issue);
  }
  if (input.action === 'share') {
    if (member.stage !== 'approval_granted' || packet.state !== 'approved') throw new CandidateActionError(409, 'Candidate approval is required before scheduling a salary discussion.');
    const breakup = salaryDraft?.lines ?? input.breakup;
    if (!breakup) throw new CandidateActionError(400, 'Save the salary draft before sharing it.');
    if (salaryDraft && !input.payrollConfirmed) throw new CandidateActionError(400, 'Confirm payroll details before sharing the salary breakdown.');
    const calculated = ctcSnapshot(breakup);
    const groups = breakupGroups(breakup, calculated ? CTC_ROWS : (await loadRecruitmentConfig(client, orgId)).outreach.offer);
    if (groups.other.length || groups.net < 0 || groups.gross <= 0) {
      throw new CandidateActionError(400, 'Check the salary earnings, deductions and benefits before sharing.');
    }
    if (calculated && !salaryDraft) {
      const review = input.payrollReview;
      if (!review) throw new CandidateActionError(400, 'Confirm payroll details before sharing the salary breakdown.');
      const [, state, skill, basic, vda] = CTC_REVIEW_ROWS;
      if ((breakup['Basic pay'] ?? 0) < review.basicFloor || (breakup['Variable dearness allowance'] ?? -1) < review.vdaFloor) {
        throw new CandidateActionError(400, 'Basic pay and VDA must meet the confirmed wage floors.');
      }
      Object.assign(breakup, { [state]: CTC_STATES.indexOf(review.state), [skill]: CTC_SKILLS.indexOf(review.skill), [basic]: review.basicFloor, [vda]: review.vdaFloor });
    }
    const person = await contact(client, orgId, member.candidate_id);
    if (input.email && !person.email) throw new CandidateActionError(400, 'Add the candidate’s email address first.');
    const now = deps.now?.() ?? new Date();
    const upcoming = packet.salary_meeting_id && packet.meeting_url && Date.parse(packet.salary_meeting_at ?? '') > now.getTime()
      ? checked(await client.from('meeting_notes').select('id,scheduled_for').eq('id', packet.salary_meeting_id).in('status', ['scheduled', 'live']).maybeSingle()) : null;
    const when = upcoming ? new Date(upcoming.scheduled_for) : input.meetingAt ? istToInstant(input.meetingAt) : new Date(packet.salary_meeting_at ?? '');
    if (!Number.isFinite(+when) || +when <= +now || (!upcoming && input.meetingAt && instantToIst(when) !== input.meetingAt)) {
      throw new CandidateActionError(400, 'Choose a future date and time for the salary discussion.');
    }
    if (+when > +now + 366 * 86_400_000) throw new CandidateActionError(400, 'Choose a salary discussion time within the next year.');

    let meetingId = upcoming?.id as string | undefined;
    let meetingUrl = packet.meeting_url;
    let createdMeetingId: string | undefined;
    const token = newToken();
    const url = `${base}/api/recruitment/salary-discussion/${token}`;
    try {
      if (!meetingId) {
        if (!deps.createMeeting) throw new CandidateActionError(503, 'Meeting scheduling is unavailable.');
        const meeting = await deps.createMeeting(by.id, { title: `Salary discussion · ${packet.details.profile}`.slice(0, 150),
          kind: 'online', scheduledFor: when.toISOString(), attendeeIds: [], extraNames: [], confidential: true });
        meetingId = createdMeetingId = meeting.id;
        if (!meeting.joinPath) throw new CandidateActionError(503, 'The meeting service could not create a join link.');
        meetingUrl = new URL(meeting.joinPath, base).href;
      }
      const values = { hash: hash(token), previousSalaryHash: packet.salary_hash, meetingId, meetingUrl };
      if (salaryDraft) await salaryStep('share', { ...values, draftId: salaryDraft.id });
      else checked(await client.rpc('recruitment_share_salary_meeting', {
        p_org: orgId, p_member: member.id, p_latest: expected, p_by: by.id, p_name: by.name,
        p_values: { ...values, breakup },
      }));
    } catch (error) {
      if (createdMeetingId) {
        const saved = await client.from(TABLE).select('salary_meeting_id').eq('organization_id', orgId).eq('id', packet.id).maybeSingle();
        if (!saved.error && saved.data?.salary_meeting_id !== createdMeetingId) {
          await deps.discardMeeting?.(by.id, createdMeetingId).catch(() => console.error('[candidates] Could not discard the unused salary meeting'));
        }
      }
      throw error;
    }
    const warnings = [];
    if (input.email) {
      const calendar = interviewCalendar(meetingId!, when.toISOString(), 'Salary discussion', meetingUrl ?? '');
      try {
        const { outreach } = await loadRecruitmentConfig(client, orgId);
        if (!channelEnabled(outreach,'salary_discussion','email')) return {url, warnings:['Salary discussion emails are disabled in HR Configs.']};
        const mail = workflowEmail(outreach, 'salary_discussion', '', '', { url, label: 'View salary discussion' },
          { candidate_name: packet.details.candidateName, role: packet.details.profile, interview_time: istText(when) });
        await deps.sendEmail(person.email!, mail.subject, mail.html, [{ ...calendar, filename: 'salary-discussion.ics' }]);
      }
      catch { warnings.push('Email failed. Copy the link to share it or try again.'); }
    }
    return { url, warnings };
  }

  if (member.stage !== 'salary_completed' || (packet.state !== 'draft' && packet.state !== 'approved')) {
    throw new CandidateActionError(409, 'Complete the salary discussion before sending the LOI.');
  }
  const letter = input.letter.replace(/\{\{\s*joining_date\s*\}\}/g, input.joiningDate);
  if (letterGaps(letter).length) throw new CandidateActionError(400, 'Fill all the blanks in the LOI before sending.');
  const person = await contact(client, orgId, member.candidate_id);
  if (input.channels.email && !person.email) throw new CandidateActionError(400, 'Add the candidate’s email address first.');
  if (input.channels.whatsapp && (!deps.sendWhatsApp || !parsePhone(person.phone ?? '').key)) throw new CandidateActionError(400, 'Add a valid candidate WhatsApp number first.');
  if (!salaryDraft && !packet.breakup) throw new CandidateActionError(400, 'Save the salary draft before sending the LOI.');
  const { hrHead } = await loadRecruitmentConfig(client, orgId);
  let hr: string | null = null;
  for (const id of [hrHead.userId, hrHead.backupUserId]) {
    if (id && id !== by.id && canActAtApprovalLevel(await candidateRoleFacts(id, orgId, client), 'hr_head')) { hr = id; break; }
  }
  const prepared = checked(await client.rpc('recruitment_prepare_profile_offer', {
    p_org: orgId, p_member: member.id, p_latest: expected, p_by: by.id, p_name: by.name, p_draft: salaryDraft?.id ?? null,
    p_amount: packet.state === 'approved' ? Number(packet.details.proposedCtc) : salaryDraft ? ctcTotals(salaryDraft.lines).annual : 0,
    p_letter: letter, p_joining: input.joiningDate, p_hr: hr, p_allow_direct: input.allowDirect === true,
  }));
  if (!prepared.ready) {
    if (prepared.notify) await notifyProfileOfferReviewer(client, orgId, deps, prepared.id, prepared.notify);
    return { awaitingApproval: true, warnings: [] };
  }
  const warnings: string[] = [];
  await releaseOffer(client, orgId, by, prepared.id, deps, input.channels, warnings);
  return { warnings };
}

/** The candidate and role facts a new salary draft packet starts with; HR completes the rest in the approval form. */
async function draftDetails(client: SupabaseClient, orgId: string, member: { candidate_id: string; position_id: string }) {
  const [person, position, [hod]] = await Promise.all([
    client.from('candidates').select('full_name').eq('organization_id', orgId).eq('id', member.candidate_id).maybeSingle().then(checked),
    getPosition(client, orgId, member.position_id),
    departmentHods(client, orgId, [member.position_id]),
  ]);
  return { candidateName: person?.full_name ?? '', profile: position.title, department: hod?.department ?? '', location: position.location ?? '' };
}

async function contact(client: SupabaseClient, orgId: string, candidateId: string) {
  if (!await canContactCandidate(client, orgId, candidateId)) throw new CandidateActionError(409, 'Candidate contact is blocked.');
  const person = checked(await client.from('candidates').select('email,phone').eq('organization_id', orgId).eq('id', candidateId).maybeSingle());
  if (!person) throw new CandidateActionError(404, 'This candidate is unavailable.');
  return person;
}

type ApprovalOutreach = Awaited<ReturnType<typeof loadRecruitmentConfig>>['outreach'];
type Reviewer = Awaited<ReturnType<typeof people>>[number];
type ApprovalContext = { candidateName: string; positionTitle: string; details: ApprovalDetails; recruiter: string };
function approvalValues(outreach: ApprovalOutreach, reviewer: Reviewer, url: string, { candidateName, positionTitle, details, recruiter }: ApprovalContext) {
  return { candidate_name: candidateName, role: positionTitle, reviewer_name: reviewer.name, recruiter_name: recruiter, department: details.department,
    location: details.location, joining_date: details.joiningDate, approval_link: url, first_name: reviewer.name.split(' ')[0], full_name: reviewer.name,
    company: outreach.companyName };
}
function approvalDelivery(outreach: ApprovalOutreach, channels: DeliveryChannels, reviewer: Reviewer, url: string,
  context: ApprovalContext, deps: FlowDeps, emailText?: EmailOverride) {
  const { candidateName, positionTitle, details, recruiter } = context;
  const event = 'candidate_approval';
  channels = {email:channels.email && channelEnabled(outreach,event,'email'),whatsapp:channels.whatsapp && channelEnabled(outreach,event,'whatsapp')};
  if (!channels.email && !channels.whatsapp) throw new CandidateActionError(409,'The selected approval channels are disabled in HR Configs.');
  if (channels.email && !reviewer.email) throw new CandidateActionError(400, 'This reviewer has no email address.');
  const phone = parsePhone(reviewer.phone ?? '').key;
  let whatsapp: Parameters<NonNullable<FlowDeps['sendWhatsApp']>>[0] | null = null;
  let whatsappText: string | null = null;
  if (channels.whatsapp) {
    const t = outreach.templates.find(x => x.id === 'wa_candidate_approval' && x.channel === 'whatsapp');
    if (!phone || !deps.sendWhatsApp || !t?.campaign) throw new CandidateActionError(400, 'Set up the approval WhatsApp template and reviewer’s phone first.');
    const { params, gaps } = whatsappParams(t, { first_name: reviewer.name.split(' ')[0], full_name: reviewer.name,
      candidate_name: candidateName, role: positionTitle, company: outreach.companyName, approval_link: url });
    if (gaps.length) throw new CandidateActionError(400, 'Complete the approval WhatsApp template first.');
    whatsapp = { phone: `91${phone}`, campaignName: t.campaign, templateParams: params, userName: reviewer.name };
    whatsappText = fillTemplate(t.body, approvalValues(outreach, reviewer, url, context)).text;
  }
  const rows = [['Department', details.department], ['Location', details.location], ['Proposed joining date', details.joiningDate]]
    .filter(([, value]) => value).map(([label, value]) => `<p><strong>${esc(label)}</strong> · ${esc(value)}</p>`).join('');
  let mail: ReturnType<typeof workflowEmail> | null = null;
  try {
    mail = channels.email ? workflowEmail(outreach, event, '', rows,
      { url, label: 'Review candidate' }, { candidate_name: candidateName, role: positionTitle, reviewer_name: reviewer.name,
        recruiter_name: recruiter, department: details.department, location: details.location, joining_date: details.joiningDate, approval_link: url }, emailText) : null;
  } catch (error) {
    if (!emailText) throw error;
    throw new CandidateActionError(400, error instanceof Error ? error.message.replace(/^Complete the .* template details/, 'The email uses unknown placeholders') : 'Check the email text.');
  }
  return { mail, whatsappText, send: async () => {
    const warnings: string[] = [];
    if (mail) try { await deps.sendEmail(reviewer.email!, mail.subject, mail.html); }
    catch { warnings.push('Approval email failed. You can resend the request from the profile.'); }
    if (whatsapp) try { if (!(await deps.sendWhatsApp!(whatsapp)).success) throw new Error(); }
    catch { warnings.push('Approval WhatsApp failed. You can resend the request from the profile.'); }
    return warnings;
  } };
}

export async function approvalLetter(client: SupabaseClient, orgId: string, memberId: string, by: Actor) {
  const member = await memberFor(client, orgId, memberId);
  if (member.stage !== 'salary_completed') throw new CandidateActionError(409, 'Complete the salary discussion before opening the LOI.');
  const row = checked(await client.from(TABLE).select('id,state,details,breakup').eq('organization_id', orgId).eq('member_id', memberId)
    .order('created_at', { ascending: false }).order('id', { ascending: false }).limit(1).maybeSingle());
  if (!row || (row.state !== 'draft' && row.state !== 'approved')) throw new CandidateActionError(409, 'Save the salary calculation in the CTC calculator first.');
  const saved = checked(await client.from('recruitment_offers').select('letter,joining_date,proposed_ctc').eq('organization_id', orgId).eq('candidate_approval_id', row.id).maybeSingle());
  const config = await loadRecruitmentConfig(client, orgId);
  const d = row.details as PacketRow['details'];
  const breakup = d._salaryDraft?.lines ?? row.breakup;
  if (!breakup) throw new CandidateActionError(400, 'Save the salary draft before opening the LOI.');
  const annexure = breakupGroups(breakup, ctcSnapshot(breakup) ? CTC_ROWS : config.outreach.offer);
  const annual = annexure.annualCtc;
  const issue = row.state === 'approved' ? approvedPayIssue(d, { ...annexure, annual }) : '';
  if (issue) throw new CandidateActionError(409, issue);
  const values: Record<string, string | null> = { candidate_name: d.candidateName, role: d.profile, company: config.outreach.companyName, location: d.location,
    ctc: `₹${annual.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`, joining_date: null, recruiter_name: by.name };
  return { letter: Number(saved?.proposed_ctc) === annual && saved?.letter
      ? saved.letter : (config.offerLetter || DEFAULT_OFFER_LETTER).replace(/\{\{\s*([a-z_]+)\s*\}\}/g, (all, key: string) => values[key] || all),
    joiningDate: saved?.joining_date ?? d.joiningDate ?? '', draftId: d._salaryDraft?.id ?? null, approvalId: row.id as string, annexure };
}

export async function openApprovalLink(client: SupabaseClient, token: string, kind: 'review' | 'salary') {
  if (!validToken(token)) return null;
  const row = checked(await client.from(TABLE).select(columns).eq(kind === 'review' ? 'review_hash' : 'salary_hash', hash(token)).maybeSingle()) as unknown as PacketRow | null;
  if (!row || !(Date.parse((kind === 'review' ? row.review_expires_at : row.salary_expires_at) ?? '') > Date.now())) return null;
  const latest = checked(await client.from(TABLE).select('id').eq('organization_id', row.organization_id).eq('member_id', row.member_id)
    .order('created_at', { ascending: false }).order('id', { ascending: false }).limit(1).maybeSingle());
  if (latest?.id !== row.id) return null;
  const member = await memberFor(client, row.organization_id, row.member_id);
  if (kind === 'review') {
    const [hod] = await departmentHods(client, row.organization_id, [member.position_id]);
    if (!addressedToHod(row, hod)) return null;
  }
  return { row, member };
}

export async function respondToApprovalLink(client: SupabaseClient, link: NonNullable<Awaited<ReturnType<typeof openApprovalLink>>>,
  token: string, kind: 'review' | 'salary', by: Actor | null, body: { decision: unknown; reason: unknown }, deps: FlowDeps) {
  const { row, member } = link;
  const decision = kind === 'review' ? z.enum(['approved', 'rejected', 'changes']) : z.enum(['agreed', 'changes']);
  const result = z.object({ decision, reason: z.string().trim().max(2000) }).safeParse(body);
  if (!result.success) throw new CandidateActionError(400, 'Choose a response and use up to 2,000 characters for the reason.');
  await step(client, member, row.organization_id, row.id, kind === 'review' ? 'review' : 'respond', by,
    { hash: hash(token), ...result.data });
  const state = result.data.decision;
  const message = kind === 'review' ? `Candidate approval ${state === 'changes' ? 'returned for changes' : state}`
    : state === 'agreed' ? 'Candidate agreed to the proposed salary' : 'Candidate requested salary changes';
  try {
    const memberships = checked(await client.from('organization_memberships').select('user_id').eq('organization_id', row.organization_id)
      .eq('is_active', true).in('role', [...CANDIDATE_ACCESS_ROLES]));
    const hr = await people(client, (memberships ?? []).map(item => item.user_id));
    const url = `${deps.appUrl}/recruitment?view=pipeline&position=${member.position_id}`;
    const { outreach } = await loadRecruitmentConfig(client, row.organization_id);
    const attempts = await Promise.allSettled([
      ...hr.filter(u => u.email && channelEnabled(outreach,'approval_response','email')).map(async u => {
        const mail = workflowEmail(outreach, 'approval_response', '', textHtml(result.data.reason), { url, label: 'Open candidate record' },
          { reviewer_name: u.name, decision: message, role: row.details.profile, candidate_name: row.details.candidateName });
        await deps.sendEmail(u.email!, mail.subject, mail.html);
      }),
      ...(channelEnabled(outreach,'approval_response','app') ? [deps.notifyInApp?.(hr.map(u => u.id), { organizationId: row.organization_id, title: message, message: `${row.details.candidateName} · ${row.details.profile}`, deepLink: `/recruitment?view=pipeline&position=${member.position_id}` })] : []),
    ]);
    if (attempts.some(attempt => attempt.status === 'rejected')) console.error('[candidates] Some approval notifications failed');
  } catch { console.error('[candidates] Could not notify HR about the candidate response'); }
  return message;
}
