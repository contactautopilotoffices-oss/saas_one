import {departmentKey,loadHrRules,logDelivery,permits} from './hr-routing';
import { messageEditsSchema, type MessageEdits } from "./message-edits";
import { positionDesignation } from "./position-designation";
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import type { Actor } from './actions';
import { canActAtApprovalLevel, candidateRoleFacts } from './access';
import { notifyProfileOfferReviewer } from './hiring';
import { canContactCandidate, canUseCandidate, candidateConsent } from './candidate-consent';
import type { ApprovalDetails, ApprovalPacket, ApprovalPosition, DeliveryChannels } from './candidate-approval-types';
import { DEFAULT_APPROVAL_FORM, monthlyCtc, salaryHike, type ApprovalCompensation, type ApprovalFormField, type SalaryCtcDraft } from './candidate-approval-types';
import { CANDIDATE_ACCESS_ROLES } from './config';
import { calculateCompensation, CTC_MODES, CTC_REVIEW_ROWS, CTC_ROWS, CTC_SKILLS, CTC_STATES, ctcSnapshot, ctcTotals, type CtcMode } from './ctc-calculator';
import { interviewCalendar } from './flow-message';
import { breakupGroups, DEFAULT_OFFER_LETTER, instantToIst, istText, istToInstant, letterGaps, releaseOffer, type FlowDeps } from './hiring';
import type { InterviewDeps } from './interviews';
import { managerReviews } from './interview-plan';
import { parsePhone } from './normalize';
import { whatsappParams } from './outreach-settings';
import { getPosition, listMemberships } from './positions';
import { CandidateActionError } from './records';
import type { ApprovalRoute, RecruitmentConfig } from './types';
import { headOfDepartment, loadRecruitmentConfig, offersDirectorChoice, reportingManagerId } from './requisitions';
import { escapeReviewText as esc } from './review-page';
import { stageName } from './stage-list';
import { loadStages } from './stages';

const TABLE = 'recruitment_candidate_approvals';
const TEST_TABLE = 'recruitment_approval_test_reviews';
const TEST_PREFIX = 'test-';
const testColumns = 'id, organization_id, member_id, state, details, reviewer_id, reviewer_name, reviewed_at, review_reason, review_expires_at';
const columns = 'id, organization_id, member_id, state, details, reviewer_id, reviewer_name, reviewed_at, review_reason, review_expires_at, salary_hash, salary_expires_at, meeting_url, salary_meeting_id, salary_meeting_at, breakup, salary_response, salary_reason, salary_responded_at';
const hash = (token: string) => createHash('sha256').update(token).digest('hex');
const newToken = () => randomBytes(32).toString('base64url');
const validToken = (token: string) => /^[A-Za-z0-9_-]{43}$/.test(token);
type PacketRow = {
  id: string; organization_id: string; member_id: string; state: ApprovalPacket['state'];
  details: ApprovalDetails & { _reviewers?: string[]; _form?: ApprovalFormField[]; _compensation?: ApprovalCompensation; _salaryDraft?: SalaryCtcDraft };
  reviewer_id: string | null; reviewer_name: string | null; reviewed_at: string | null; review_reason: string | null; review_expires_at: string;
  salary_hash: string | null; salary_expires_at: string | null; meeting_url: string | null; salary_meeting_id: string | null;
  salary_meeting_at: string | null; breakup: ApprovalPacket['breakup'];
  salary_response: ApprovalPacket['salaryResponse']; salary_reason: string | null; salary_responded_at: string | null;
};

function checked<T>({ data, error }: { data: T; error: { code?: string; message?: string } | null }): T {
  if (error && /recruitment_approval_test_reviews/.test(error.message ?? '') && ['PGRST205', '42P01'].includes(error.code ?? '')) {
    throw new CandidateActionError(503, 'Apply the approval test reviews migration to send test requests.');
  }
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
  delete details._reviewers;
  delete details._form;
  delete details._compensation;
  delete details._salaryDraft;
  return details;
}

function toPacket(row: PacketRow): ApprovalPacket {
  return { id: row.id, state: row.state, details: formDetails(row.details), compensation: row.details._compensation, salaryDraft: row.details._salaryDraft, reviewer: row.reviewer_name, reviewReason: row.review_reason, reviewedAt: row.reviewed_at,
    meetingUrl: row.meeting_url, meetingAt: row.salary_meeting_at, breakup: row.breakup, salaryResponse: row.salary_response, salaryReason: row.salary_reason, salaryRespondedAt: row.salary_responded_at };
}

async function departmentRouting(client:SupabaseClient,org:string,department?:string|null) {
  const key=departmentKey(department);
  if(!key)return;
  const ids=(await loadHrRules(client,org)).routes[key]?.approvers;
  if(!ids?.length)return;
  const active=checked(await client.from('organization_memberships').select('user_id').eq('organization_id',org).eq('is_active',true).in('user_id',ids));
  const team=await people(client,ids.filter(id=>active?.some(m=>m.user_id===id)));
  const options=team.length===ids.length?[{id:ids[0],role:department+' · Any one can approve',name:team.map(p=>p.name).join(', ')}]:[];
  return {options,team,choose:false,missingHod:false};
}

async function candidateRouting(client: SupabaseClient, orgId: string, req: { id: string; raised_by: string | null; department: string | null; approval_route: ApprovalRoute | null }, config: RecruitmentConfig) {
  const route = req.approval_route;
  const managerId = route?.steps?.[0]?.id ?? (req.raised_by ? await reportingManagerId(client, orgId, req.raised_by) : null);
  const directorChoice = route?.directorChoice ?? (managerId ? offersDirectorChoice((await people(client, [managerId]))[0]?.email) : false);
  const hod = headOfDepartment(config, req.department);
  let choices: { id: string; role: string }[];
  if (directorChoice && managerId) {
    choices = [...(hod && hod !== managerId ? [{ id: hod, role: 'Department HOD' }] : []), { id: managerId, role: 'Director' }];
  } else if (route?.candidateHod) {
    choices = hod ? [{ id: hod, role: 'Department HOD' }] : [];
  } else if (route?.businessApprover) {
    const { id, level } = route.businessApprover;
    choices = [{ id, role: level === 'hod' ? 'Department HOD' : 'Reporting manager' }];
  } else {
    const last = checked(await client.from('recruitment_requisition_approvals').select('by_user,level')
      .eq('organization_id', orgId).eq('requisition_id', req.id).eq('action', 'approved')
      .in('level', ['manager','hod']).order('created_at', { ascending: false }).limit(1));
    if (!route && !last?.[0]?.by_user) return undefined;
    choices = last?.[0]?.by_user ? [{ id: last[0].by_user, role: last[0].level === 'hod' ? 'Department HOD' : 'Reporting manager' }] : [];
  }
  const ids = choices.map(c => c.id);
  const active = ids.length ? checked(await client.from('organization_memberships').select('user_id').eq('organization_id', orgId).eq('is_active', true).in('user_id', ids)) : [];
  const users = await people(client, (active ?? []).map(m => m.user_id));
  const options = choices.flatMap(c => {
    const person = users.find(user => user.id === c.id);
    return person ? [{ ...c, name: person.name }] : [];
  });
  return { choose: directorChoice, options, missingHod: directorChoice && !options.some(o => o.id === hod) };
}

const reqColumns = 'id, approval_route, position_id, raised_by, raised_by_name, department, location, role_title, budget_min_ctc, budget_max_ctc, replacing_name, request_type, reporting_manager, target_joining_date, justification';
export async function candidateApprovalOverview(client: SupabaseClient, orgId: string, candidateId: string): Promise<ApprovalPosition[]> {
  if (!canUseCandidate(await candidateConsent(client, orgId, candidateId))) return [];
  const memberships = await listMemberships(client, orgId, candidateId);
  if (!memberships.length) return [];
  const ids = memberships.map(row => row.position.id);
  const [packets, requests, offers, { stages }, tests] = await Promise.all([
    client.from(TABLE).select(columns).eq('organization_id', orgId).in('member_id', memberships.map(row => row.member.id)).order('created_at', { ascending: false }).order('id', { ascending: false }),
    client.from('recruitment_requisitions').select(reqColumns).eq('organization_id', orgId).in('position_id', ids)
      .eq('status', 'approved').is('deleted_at', null).order('created_at', { ascending: false }),
    client.from('recruitment_offers').select('id,position_id,status,response_reason,candidate_approval_id,final_offer_file_name,generated_offer_revision,uploaded_offer_revision,final_offer_email_state,final_offer_emailed_at').eq('organization_id', orgId).eq('candidate_id', candidateId)
      .in('position_id', ids).order('created_at', { ascending: false }),
    loadStages(client, orgId),
    client.from(TEST_TABLE).select('id, member_id, reviewer_id, reviewer_name, state, review_reason, details').eq('organization_id', orgId)
      .in('member_id', memberships.map(row => row.member.id))
      .or(`state.neq.pending,review_expires_at.gt.${new Date().toISOString()}`).order('created_at', { ascending: false }).limit(60),
  ]);
  const packetRows = (checked(packets) ?? []) as unknown as PacketRow[];
  const requestRows = checked(requests) ?? [];
  const offerRows = checked(offers) ?? [];
  const testRows = (tests.error && ['PGRST205', '42P01'].includes(tests.error.code ?? '') ? [] : checked(tests) ?? []) as (NonNullable<ApprovalPosition['testReviews']>[number] & {
    member_id: string; reviewer_id: string; details: PacketRow['details'];
  })[];
  const replies = packetRows.length ? (checked(await client.from('candidate_actions').select('id,position_id,to_value,remark,created_by_name,created_at')
    .eq('organization_id', orgId).eq('candidate_id', candidateId).in('position_id', ids)
    .contains('meta', { kind: 'candidate_approval' }).in('to_value', ['Candidate approval granted', 'Candidate approval rejected', 'Candidate approval returned for changes', 'Candidate agreed to the proposed salary', 'Candidate requested salary changes'])
    .order('created_at', { ascending: false }).limit(100)) ?? []) : [];
  return Promise.all(memberships.map(async ({ member, position }) => {
    const requisition = requestRows.find(r => r.position_id === position.id);
    const packet = packetRows.find(r => r.member_id === member.id);
    const loi = offerRows.find(r => r.position_id === position.id && r.candidate_approval_id && r.candidate_approval_id === packet?.id)
      ?? offerRows.find(r => r.position_id === position.id);
    const selection = member.stage === 'pending_approval' && !packet
      ? (await managerReviews(client, orgId, position.id)).find(r => r.meta.memberId === member.id && r.meta.reviewStage === 'final_select' && r.meta.decision === 'select') : null;
    const route=await departmentRouting(client,orgId,position.department||requisition?.department);
    const raiser = requisition?.raised_by_name || (requisition?.raised_by ? (await people(client, [requisition.raised_by]))[0]?.name : null);
    return { memberId: member.id, positionId: position.id, title: positionDesignation(position) ?? position.title, stage: member.stage, stageName: stageName(stages, member.stage),
      raiser: raiser ?? null, routing: route ? {options:route.options,choose:false,missingHod:false} : requisition ? await candidateRouting(client, orgId, requisition, await loadRecruitmentConfig(client, orgId)) : undefined, packet: packet ? toPacket(packet) : null,
      testReviews: testRows.filter(review => review.member_id === member.id).map(({ id, reviewer_name, state, review_reason, reviewer_id, details }) => ({
        id, reviewer_name, state, review_reason, ...(state === 'changes' ? { revision: { reviewerId: reviewer_id, details: formDetails(details) } } : {}),
      })),
      responses: replies.filter(reply => reply.position_id === position.id).map(reply => ({ id: reply.id, message: reply.to_value,
        reason: reply.remark, byName: reply.created_by_name, at: reply.created_at })),
      defaults: { profile: positionDesignation(position) ?? requisition?.role_title ?? position.title, department: requisition?.department ?? '', location: requisition?.location ?? position.location ?? '',
        budgetMin: String(requisition?.budget_min_ctc ?? ''), budgetMax: String(requisition?.budget_max_ctc ?? ''),
        replacement: requisition?.replacing_name ?? '', replacementOf: requisition?.replacing_name ?? '', reportingTo: requisition?.reporting_manager ?? '',
        joiningDate: requisition?.target_joining_date ?? '', reason: requisition?.justification ?? '', status: stageName(stages, member.stage),
        positionType: requisition?.request_type === 'replacement' ? 'Replacement' : requisition?.request_type === 'new' ? 'New Position' : '',
        proposedCtc: String(selection?.meta.proposedCtc ?? '') },
      loi: loi ? { status: loi.status, reason: loi.response_reason } : null,
      offerLetter: loi?.candidate_approval_id && (loi.status === 'accepted' || loi.final_offer_file_name || loi.generated_offer_revision)
        ? { offerId: loi.id, fileName: loi.final_offer_file_name, generatedRevision: loi.generated_offer_revision, uploadedRevision: loi.uploaded_offer_revision, emailState: loi.final_offer_email_state, emailedAt: loi.final_offer_emailed_at } : null,
    };
  }));
}

async function people(client: SupabaseClient, ids: string[]) {
  if (!ids.length) return [];
  const rows = checked(await client.from('users').select('id,full_name,email,phone').in('id', [...new Set(ids)]));
  return (rows ?? []).map(row => ({ id: row.id as string, name: (row.full_name || row.email || 'Team member') as string,
    email: row.email as string | null, phone: row.phone as string | null }));
}

export async function approvalTeams(client: SupabaseClient, orgId: string, testReviewer?: string) {
  let membership = client.from('organization_memberships').select('user_id,role').eq('organization_id', orgId).eq('is_active', true);
  let employees = client.from('employee_profiles').select('user_id,department,department_id').eq('organization_id', orgId).eq('is_active', true);
  if (testReviewer) { membership = membership.eq('user_id', testReviewer); employees = employees.eq('user_id', testReviewer); }
  const [memberships, profiles, departments] = await Promise.all([
    membership, employees, client.from('departments').select('id,code').in('code', ['HR', 'TECH']).eq('is_active', true),
  ]);
  const roles = checked(memberships) ?? [];
  const active = new Set(roles.map(row => row.user_id));
  const hr = new Set(roles.filter(row => (CANDIDATE_ACCESS_ROLES as readonly string[]).includes(row.role)).map(row => row.user_id));
  const tech = new Set(roles.filter(row => row.role === 'tech').map(row => row.user_id));
  const codes = new Map((checked(departments) ?? []).map(department => [department.id, department.code]));
  for (const profile of checked(profiles) ?? []) {
    if (!active.has(profile.user_id)) continue;
    const name = profile.department?.trim().toLowerCase();
    const code = codes.get(profile.department_id);
    if (code === 'HR' || !profile.department_id && (name === 'hr' || name === 'human resources')) hr.add(profile.user_id);
    if (code === 'TECH' || !profile.department_id && name === 'tech') tech.add(profile.user_id);
  }
  const users = await people(client, [...hr, ...tech]);
  users.sort((a, b) => a.name.localeCompare(b.name));
  return { hr: users.filter(u => hr.has(u.id)), tech: users.filter(u => tech.has(u.id)) };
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
  positionType: z.enum(['', 'New Position', 'Replacement']).optional(), replacedBy: text.optional(), replacementOf: text.optional(), hodNote: text.optional(),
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
  z.object({ action: z.literal('request'), edits: messageEditsSchema.optional(), target: z.enum(['raiser', 'route', 'hr', 'tech']), reviewerId: z.uuid().optional(), details: detailsSchema, channels: channelsSchema }),
  z.object({ action: z.literal('draft'), draftId: z.uuid().nullish(), compensation: compensationSchema }),
  z.object({ action: z.literal('share'), edits: messageEditsSchema.optional(), meetingAt: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/, 'Pick the salary discussion date and time.').optional(),
    draftId: z.uuid().nullish(), breakup: z.record(z.string().max(60), z.number().min(0).max(1_000_000_000)).optional(), email: z.boolean(),
    payrollConfirmed: z.literal(true).optional(),
    payrollReview: z.object({ state: z.enum(CTC_STATES), skill: z.enum(CTC_SKILLS), basicFloor: z.number().positive().max(1_000_000),
      vdaFloor: z.number().min(0).max(1_000_000), confirmed: z.literal(true) }).optional() }),
  z.object({ action: z.literal('loi'), edits: messageEditsSchema.optional(), draftId: z.uuid().nullish(), letter: z.string().trim().min(20).max(20_000), joiningDate: dated, channels: channelsSchema }),
]);

async function step(client: SupabaseClient, member: { id: string }, orgId: string, latest: string | null, action: string, by: Pick<Actor, 'id' | 'name'> | null, values: object) {
  return checked(await client.rpc('recruitment_candidate_step', {
    p_org: orgId, p_member: member.id, p_latest: latest, p_action: action, p_by: by?.id ?? null, p_name: by?.name ?? null, p_values: values,
  })) as string | null;
}

function reviewEmail(name: string, url: string, link = 'Open candidate profile', reason?: string) {
  return `<p>${esc(name)}</p>${reason ? `<p style="white-space:pre-wrap">${esc(reason)}</p>` : ''}<p><a href="${esc(url)}">${esc(link)}</a></p>`;
}

export interface ApprovalWorkflowDeps extends FlowDeps {
  createMeeting?: InterviewDeps['createMeeting'];
  discardMeeting?: (userId: string, meetingId: string) => Promise<unknown>;
}

export async function approvalAction(client: SupabaseClient, orgId: string, by: Actor, body: Record<string, unknown>, deps: ApprovalWorkflowDeps) {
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
  if (input.action !== 'request' && (input.draftId ?? null) !== (salaryDraft?.id ?? null)) {
    throw new CandidateActionError(409, 'The salary draft changed. Reopen it to use the latest version.');
  }
  if (input.action === 'draft') {
    if (!packet || packet.state !== 'approved' || !['approval_granted', 'salary_pending', 'salary_completed'].includes(member.stage)) {
      throw new CandidateActionError(409, 'Open the calculator after candidate approval.');
    }
    const data = input.compensation;
    const calculation = calculateCompensation(data.scenario, data.inputs);
    if (!calculation || calculation.issue || ctcTotals(calculation.lines).annual <= 0) {
      throw new CandidateActionError(400, calculation?.issue || 'Check the salary calculator inputs.');
    }
    const [, state, skill, basic, vda] = CTC_REVIEW_ROWS;
    const draft: SalaryCtcDraft = { ...data, id: randomUUID(), savedAt: (deps.now?.() ?? new Date()).toISOString(),
      lines: { ...calculation.lines, [state]: CTC_STATES.indexOf(data.inputs.state), [skill]: CTC_SKILLS.indexOf(data.skill),
        [basic]: data.inputs.basicFloor, [vda]: data.inputs.vda } };
    await salaryStep('save', { draft, draftId: input.draftId ?? null });
    return { warnings: [], draft };
  }

  const base = deps.appUrl;
  if (!base) throw new CandidateActionError(503, 'Set the app URL before sending recruitment links.');

  if (input.action === 'request') {
    if (member.stage !== 'pending_approval') throw new CandidateActionError(409, 'Move the candidate to Pending Approval first.');
    const config = await loadRecruitmentConfig(client, orgId);
    const fields = config.candidateApprovalForm ?? DEFAULT_APPROVAL_FORM;
    const proposal = input.details;
    const hike = salaryHike(input.details.previousSalary, proposal.proposedSalary);
    const details = { ...input.details, ...proposal, joiningCtcMonthly: proposal.joiningCtcMonthly || monthlyCtc(proposal.proposedCtc),
      percentageHike: hike === null ? '' : String(Math.round(hike)), replacementOf: input.details.replacementOf ?? input.details.replacement, _form: fields };
    const missing = fields.find(field => field.visible && field.required && !details[field.key]?.trim());
    if (missing) throw new CandidateActionError(400, `Fill in ${missing.label}.`);
    const positionTitle = input.channels.whatsapp ? (positionDesignation(await getPosition(client, orgId, member.position_id)) ?? details.profile) : details.profile;
    const req = checked(await client.from('recruitment_requisitions').select(reqColumns).eq('organization_id', orgId).eq('position_id', member.position_id)
      .eq('status', 'approved').is('deleted_at', null).order('created_at', { ascending: false }).limit(1).maybeSingle());
    const group=await departmentRouting(client,orgId,(await getPosition(client,orgId,member.position_id)).department||req?.department);
    if(group){
      if(input.target!=='route'||!group.options.length||input.reviewerId!==group.options[0].id)throw new CandidateActionError(409,'Check the department approvers and refresh.');
      if(group.team.some(u=>u.id===by.id))throw new CandidateActionError(400,'Another HR team member must submit this candidate for your approval.');
      const token=newToken();
      const deliveries=group.team.map(u=>approvalDelivery(config.outreach,input.channels,u,base+'/api/recruitment/candidate-approval/'+token,{candidateName:details.candidateName,positionTitle},deps,false,input.edits));
      await step(client,member,orgId,expected,'request',by,{hash:hash(token),requisition:req?.id,reviewer:group.options[0].id,reviewerName:group.options[0].name,details:{...details,_reviewers:group.team.map(u=>u.id)}});
      return {warnings:(await Promise.all(deliveries.map(deliver=>deliver(client,orgId,member.candidate_id)))).flat()};
    }
    const routing = req ? await candidateRouting(client, orgId, req, config) : undefined;
    if (routing && input.target !== 'route') throw new CandidateActionError(400, 'Choose a reviewer from the requisition approval route.');
    if (input.target === 'hr' || input.target === 'tech') {
      if (!input.reviewerId) throw new CandidateActionError(400, 'Select an individual HR or Tech member for this test.');
      const team = (await approvalTeams(client, orgId, input.reviewerId))[input.target];
      const reviewer = team.find(person => person.id === input.reviewerId);
      if (!reviewer) throw new CandidateActionError(400, 'Select an active HR or Tech member for this test.');
      const token = TEST_PREFIX + newToken();
      const deliver = approvalDelivery(config.outreach, input.channels, reviewer, `${base}/api/recruitment/candidate-approval/${token}`,
        { candidateName: details.candidateName, positionTitle }, deps, true,input.edits);
      checked(await client.from(TEST_TABLE).insert({ organization_id: orgId, member_id: member.id,
        reviewer_id: reviewer.id, reviewer_name: reviewer.name, details, review_hash: hash(token) }));
      return { warnings: await deliver(client,orgId,member.candidate_id) };
    }
    const reviewerId = input.target === 'route' ? routing?.options.find(o => o.id === input.reviewerId)?.id : req?.raised_by;
    if (input.target === 'route' && !reviewerId) throw new CandidateActionError(400, 'Choose an eligible reviewer from the requisition approval route.');
    if (reviewerId === by.id) throw new CandidateActionError(400, 'Another HR team member must submit this candidate for your approval.');
    const reviewer = (await people(client, reviewerId ? [reviewerId] : []))[0];
    if (!reviewer) throw new CandidateActionError(400, 'Link a requisition with a requester before sending a live approval.');
    const token = newToken();
    const url = `${base}/api/recruitment/candidate-approval/${token}`;
    const deliver = approvalDelivery(config.outreach, input.channels, reviewer, url, { candidateName: details.candidateName, positionTitle }, deps,false,input.edits);
    await step(client, member, orgId, expected, 'request', by, { hash: hash(token), requisition: req?.id, reviewer: reviewer.id, reviewerName: reviewer.name, details });
    return { warnings: await deliver(client,orgId,member.candidate_id) };
  }

  if (!packet) throw new CandidateActionError(409, 'Request candidate approval first.');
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
        await deps.sendEmail(person.email!, input.edits?.email?.subject ?? 'Your salary discussion', reviewEmail(input.edits?.email?.body ?? `Your salary discussion is scheduled for ${istText(when)}.`, url, 'View salary annexure and join the meeting'),
          [{ ...calendar, filename: 'salary-discussion.ics' }]);
      }
      catch { warnings.push('Email failed. Copy the link to share it or try again.'); }
      await logDelivery(client,orgId,member.candidate_id,'email',person.email!,'Salary discussion',!warnings.length,member.position_id);
    }
    return { url, warnings };
  }

  if (member.stage !== 'salary_completed' || packet.salary_response !== 'agreed') {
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
    p_amount: Number(packet.details.proposedCtc),
    p_letter: letter, p_joining: input.joiningDate, p_hr: hr, p_allow_direct: true,
  }));
  if (!prepared.ready) {
    if (prepared.notify) await notifyProfileOfferReviewer(client, orgId, deps, prepared.id, prepared.notify);
    return { awaitingApproval: true, warnings: ['The LOI is awaiting offer approval.'] };
  }
  const warnings: string[] = [];
  await releaseOffer(client, orgId, by, prepared.id, deps, input.channels, warnings,input.edits);
  return { warnings };
}

async function contact(client: SupabaseClient, orgId: string, candidateId: string) {
  if (!await canContactCandidate(client, orgId, candidateId)) throw new CandidateActionError(409, 'Candidate contact is blocked.');
  const person = checked(await client.from('candidates').select('email,phone').eq('organization_id', orgId).eq('id', candidateId).maybeSingle());
  if (!person) throw new CandidateActionError(404, 'This candidate is unavailable.');
  return person;
}

type ApprovalOutreach = Awaited<ReturnType<typeof loadRecruitmentConfig>>['outreach'];
type Reviewer = Awaited<ReturnType<typeof people>>[number];
function approvalDelivery(outreach: ApprovalOutreach, channels: DeliveryChannels, reviewer: Reviewer, url: string,
  { candidateName, positionTitle }: { candidateName: string; positionTitle: string }, deps: FlowDeps, test = false, edits?:MessageEdits) {
  if (channels.email && !reviewer.email) throw new CandidateActionError(400, 'This reviewer has no email address.');
  const phone = parsePhone(reviewer.phone ?? '').key;
  let whatsapp: Parameters<NonNullable<FlowDeps['sendWhatsApp']>>[0] | null = null;
  if (channels.whatsapp) {
    const t = outreach.templates.find(x => x.id === 'wa_candidate_approval' && x.channel === 'whatsapp');
    if (!phone || !deps.sendWhatsApp || !t?.campaign) throw new CandidateActionError(400, 'Set up the approval WhatsApp template and reviewer’s phone first.');
    const { params, gaps } = whatsappParams(t, { first_name: reviewer.name.split(' ')[0], full_name: reviewer.name,
      candidate_name: candidateName, role: positionTitle, company: outreach.companyName, ...edits?.fields, approval_link: url });
    if (gaps.length) throw new CandidateActionError(400, 'Complete the approval WhatsApp template first.');
    whatsapp = { phone: `91${phone}`, campaignName: t.campaign, templateParams: params, userName: reviewer.name };
  }
  return async (db:SupabaseClient,org:string,candidate:string) => {
    const warnings: string[] = [];
    if (channels.email) try { await deps.sendEmail(reviewer.email!, edits?.email?.subject ?? (test ? 'Test candidate approval' : 'Candidate approval requested'),
      reviewEmail(edits?.email?.body ?? (test ? 'You’ve been invited to test the candidate approval form.' : 'A candidate is awaiting your review.'), url, 'Review candidate')); }
    catch { warnings.push('Approval email failed. You can resend the request from the profile.'); }
    if(channels.email)await logDelivery(db,org,candidate,'email',reviewer.name,'Candidate approval',!warnings.length);
    const previous=warnings.length;
    if (whatsapp) try { if (!(await deps.sendWhatsApp!(whatsapp)).success) throw new Error(); }
    catch { warnings.push('Approval WhatsApp failed. You can resend the request from the profile.'); }
    if(whatsapp)await logDelivery(db,org,candidate,'whatsapp',reviewer.name,'Candidate approval',warnings.length===previous);
    return warnings;
  };
}

export async function approvalLetter(client: SupabaseClient, orgId: string, memberId: string, by: Actor) {
  const member = await memberFor(client, orgId, memberId);
  if (member.stage !== 'salary_completed') throw new CandidateActionError(409, 'Complete the salary discussion before opening the LOI.');
  const row = checked(await client.from(TABLE).select('id,details,breakup,salary_response').eq('organization_id', orgId).eq('member_id', memberId)
    .order('created_at', { ascending: false }).order('id', { ascending: false }).limit(1).maybeSingle());
  if (!row || row.salary_response !== 'agreed') throw new CandidateActionError(409, 'The candidate must agree to the salary first.');
  const saved = checked(await client.from('recruitment_offers').select('letter,joining_date,proposed_ctc').eq('organization_id', orgId).eq('candidate_approval_id', row.id).maybeSingle());
  const config = await loadRecruitmentConfig(client, orgId);
  const d = row.details as PacketRow['details'];
  const breakup = d._salaryDraft?.lines ?? row.breakup;
  if (!breakup) throw new CandidateActionError(400, 'Save the salary draft before opening the LOI.');
  const annexure = breakupGroups(breakup, ctcSnapshot(breakup) ? CTC_ROWS : config.outreach.offer);
  const annual = d._salaryDraft ? ctcTotals(d._salaryDraft.lines).annual : Number(d.proposedCtc);
  const values: Record<string, string | null> = { candidate_name: d.candidateName, role: d.profile, company: config.outreach.companyName, location: d.location,
    ctc: `₹${annual.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`, joining_date: null, recruiter_name: by.name };
  return { letter: Number(saved?.proposed_ctc) === annual && saved?.letter
      ? saved.letter : (config.offerLetter || DEFAULT_OFFER_LETTER).replace(/\{\{\s*([a-z_]+)\s*\}\}/g, (all, key: string) => values[key] || all),
    joiningDate: saved?.joining_date ?? d.joiningDate, draftId: d._salaryDraft?.id ?? null, approvalId: row.id as string, annexure };
}

export async function openApprovalLink(client: SupabaseClient, token: string, kind: 'review' | 'salary') {
  if (kind === 'review' && token.startsWith(TEST_PREFIX) && validToken(token.slice(TEST_PREFIX.length))) {
    const row = checked(await client.from(TEST_TABLE).select(testColumns).eq('review_hash', hash(token))
      .gt('review_expires_at', new Date().toISOString()).maybeSingle()) as unknown as PacketRow | null;
    if (!row || !row.reviewer_id) return null;
    const teams = await approvalTeams(client, row.organization_id, row.reviewer_id);
    if (!teams.hr.length && !teams.tech.length) return null;
    const member = await memberFor(client, row.organization_id, row.member_id);
    return { row, member, test: true };
  }
  if (!validToken(token)) return null;
  const row = checked(await client.from(TABLE).select(columns).eq(kind === 'review' ? 'review_hash' : 'salary_hash', hash(token)).maybeSingle()) as unknown as PacketRow | null;
  if (!row || !(Date.parse((kind === 'review' ? row.review_expires_at : row.salary_expires_at) ?? '') > Date.now())) return null;
  const latest = checked(await client.from(TABLE).select('id').eq('organization_id', row.organization_id).eq('member_id', row.member_id)
    .order('created_at', { ascending: false }).order('id', { ascending: false }).limit(1).maybeSingle());
  if (latest?.id !== row.id) return null;
  const member = await memberFor(client, row.organization_id, row.member_id);
  return { row, member, test: false };
}

export async function respondToApprovalLink(client: SupabaseClient, link: NonNullable<Awaited<ReturnType<typeof openApprovalLink>>>,
  token: string, kind: 'review' | 'salary', by: Actor | null, body: { decision: unknown; reason: unknown }, deps: FlowDeps) {
  const { row, member } = link;
  const decision = kind === 'review' ? z.enum(['approved', 'rejected', 'changes']) : z.enum(['agreed', 'changes']);
  const result = z.object({ decision, reason: z.string().trim().max(2000) }).safeParse(body);
  if (!result.success) throw new CandidateActionError(400, 'Choose a response and use up to 2,000 characters for the reason.');
  let advanced = false;
  if (link.test) {
    if (kind !== 'review' || !by || by.id !== row.reviewer_id) throw new CandidateActionError(409, 'Open the test link with the assigned account.');
    if (result.data.decision !== 'approved' && !result.data.reason) throw new CandidateActionError(409, 'Enter a reason to reject or send back for changes.');
    const teams = await approvalTeams(client, row.organization_id, by.id);
    if (!teams.hr.length && !teams.tech.length) throw new CandidateActionError(409, 'The assigned reviewer is no longer active.');
    advanced = !!await step(client, member, row.organization_id, row.id, 'review_test', by, { hash: hash(token), ...result.data });
  } else {
    await step(client, member, row.organization_id, row.id, kind === 'review' ? 'review' : 'respond', by,
      { hash: hash(token), ...result.data });
  }
  const state = result.data.decision;
  const message = kind === 'review' ? `${link.test ? 'Test candidate approval' : 'Candidate approval'} ${state === 'changes' ? 'returned for changes' : state}`
    : state === 'agreed' ? 'Candidate agreed to the proposed salary' : 'Candidate requested salary changes';
  try {
    const memberships = checked(await client.from('organization_memberships').select('user_id').eq('organization_id', row.organization_id)
      .eq('is_active', true).in('role', [...CANDIDATE_ACCESS_ROLES]));
    const rules=await loadHrRules(client,row.organization_id);
    const hr = await people(client, (memberships ?? []).map(item => item.user_id).filter(id=>permits(rules,id,'approval_response')));
    const url = `${deps.appUrl}/recruitment?view=pipeline&position=${member.position_id}`;
    const title = `${message} · ${row.details.candidateName}`;
    const mailing=hr.filter(u=>u.email);
    const attempts = await Promise.allSettled([
      ...mailing.map(u => deps.sendEmail(u.email!, title, reviewEmail(title, url, undefined, result.data.reason))),
      ...(!link.test || advanced ? [deps.notifyInApp?.(hr.map(u => u.id), { organizationId: row.organization_id, title: message, message: `${row.details.candidateName} · ${row.details.profile}`, deepLink: `/recruitment?view=pipeline&position=${member.position_id}` })] : []),
    ]);
    await Promise.all(mailing.map((u,index)=>logDelivery(client,row.organization_id,member.candidate_id,'email',u.name,title,attempts[index].status==='fulfilled',member.position_id)));
    if(deps.notifyInApp&&attempts.length>mailing.length)await Promise.all(hr.map(u=>logDelivery(client,row.organization_id,member.candidate_id,'app',u.name,title,attempts[mailing.length].status==='fulfilled',member.position_id)));
    if (attempts.some(attempt => attempt.status === 'rejected')) console.error('[candidates] Some approval notifications failed');
  } catch { console.error('[candidates] Could not notify HR about the candidate response'); }
  return link.test ? advanced ? 'Test approval saved. The candidate moved to Approval Granted.' : 'Test response saved.' : message;
}
