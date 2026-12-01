import { createHash, randomBytes } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import type { Actor } from './actions';
import { canContactCandidate, canUseCandidate, candidateConsent } from './candidate-consent';
import type { ApprovalDetails, ApprovalPacket, ApprovalPosition, DeliveryChannels } from './candidate-approval-types';
import { CANDIDATE_ACCESS_ROLES } from './config';
import { breakupGroups, DEFAULT_OFFER_LETTER, letterGaps, lpa, releaseOffer, type FlowDeps } from './hiring';
import { managerReviews } from './interview-plan';
import { parsePhone } from './normalize';
import { whatsappParams } from './outreach-settings';
import { listMemberships } from './positions';
import { CandidateActionError } from './records';
import { loadRecruitmentConfig } from './requisitions';
import { escapeReviewText as esc } from './review-page';
import { stageName } from './stage-list';
import { loadStages } from './stages';

const TABLE = 'recruitment_candidate_approvals';
const columns = 'id, organization_id, member_id, state, details, reviewer_id, reviewer_name, reviewed_at, review_reason, review_expires_at, salary_expires_at, meeting_url, breakup, salary_response, salary_reason, salary_responded_at';
const hash = (token: string) => createHash('sha256').update(token).digest('hex');
const newToken = () => randomBytes(32).toString('base64url');
const validToken = (token: string) => /^[A-Za-z0-9_-]{43}$/.test(token);
type PacketRow = {
  id: string; organization_id: string; member_id: string; state: ApprovalPacket['state']; details: ApprovalDetails;
  reviewer_id: string | null; reviewer_name: string | null; reviewed_at: string | null; review_reason: string | null; review_expires_at: string;
  salary_expires_at: string | null; meeting_url: string | null; breakup: ApprovalPacket['breakup'];
  salary_response: ApprovalPacket['salaryResponse']; salary_reason: string | null; salary_responded_at: string | null;
};

function checked<T>({ data, error }: { data: T; error: { code?: string; message?: string } | null }): T {
  if (error?.code === 'P4201') throw new CandidateActionError(409, error.message ?? 'Refresh and try again.');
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

function toPacket(row: PacketRow): ApprovalPacket {
  return { id: row.id, state: row.state, details: row.details, reviewer: row.reviewer_name, reviewReason: row.review_reason, reviewedAt: row.reviewed_at,
    meetingUrl: row.meeting_url, breakup: row.breakup, salaryResponse: row.salary_response, salaryReason: row.salary_reason, salaryRespondedAt: row.salary_responded_at };
}

const reqColumns = 'id, position_id, raised_by, raised_by_name, department, location, role_title, budget_min_ctc, budget_max_ctc, replacing_name';
export async function candidateApprovalOverview(client: SupabaseClient, orgId: string, candidateId: string): Promise<ApprovalPosition[]> {
  if (!canUseCandidate(await candidateConsent(client, orgId, candidateId))) return [];
  const memberships = await listMemberships(client, orgId, candidateId);
  if (!memberships.length) return [];
  const ids = memberships.map(row => row.position.id);
  const [packets, requests, offers, { stages }] = await Promise.all([
    client.from(TABLE).select(columns).eq('organization_id', orgId).in('member_id', memberships.map(row => row.member.id)).order('created_at', { ascending: false }).order('id', { ascending: false }),
    client.from('recruitment_requisitions').select(reqColumns).eq('organization_id', orgId).in('position_id', ids)
      .eq('status', 'approved').is('deleted_at', null).order('created_at', { ascending: false }),
    client.from('recruitment_offers').select('id,position_id,status,response_reason,candidate_approval_id,final_offer_file_name,final_offer_email_state,final_offer_emailed_at').eq('organization_id', orgId).eq('candidate_id', candidateId)
      .in('position_id', ids).order('created_at', { ascending: false }),
    loadStages(client, orgId),
  ]);
  const packetRows = (checked(packets) ?? []) as unknown as PacketRow[];
  const requestRows = checked(requests) ?? [];
  const offerRows = checked(offers) ?? [];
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
    const raiser = requisition?.raised_by_name || (requisition?.raised_by ? (await people(client, [requisition.raised_by]))[0]?.name : null);
    return { memberId: member.id, positionId: position.id, title: position.title, stage: member.stage, stageName: stageName(stages, member.stage),
      raiser: raiser ?? null, packet: packet ? toPacket(packet) : null,
      responses: replies.filter(reply => reply.position_id === position.id).map(reply => ({ id: reply.id, message: reply.to_value,
        reason: reply.remark, byName: reply.created_by_name, at: reply.created_at })),
      defaults: { profile: requisition?.role_title ?? position.title, department: requisition?.department ?? '', location: requisition?.location ?? position.location ?? '',
        budgetMin: String(requisition?.budget_min_ctc ?? ''), budgetMax: String(requisition?.budget_max_ctc ?? ''),
        replacement: requisition?.replacing_name ?? '', proposedCtc: String(selection?.meta.proposedCtc ?? '') },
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

export async function approvalTeams(client: SupabaseClient, orgId: string) {
  const rows = checked(await client.from('organization_memberships').select('user_id,role').eq('organization_id', orgId).eq('is_active', true)
    .in('role', ['tech', ...CANDIDATE_ACCESS_ROLES]));
  const roles = rows ?? [];
  const users = await people(client, roles.map(row => row.user_id));
  return { hr: users.filter(u => roles.some(row => row.user_id === u.id && row.role !== 'tech')),
    tech: users.filter(u => roles.some(row => row.user_id === u.id && row.role === 'tech')) };
}

const dated = z.iso.date();
const amount = z.string().regex(/^\d{0,10}(?:\.\d{1,2})?$/, 'Use rupees with at most two decimal places.');
const text = z.string().trim().max(2000);
const detailsSchema = z.object({
  candidateName: text.min(1, 'Enter the candidate name.'), profile: text.min(1, 'Enter the candidate profile.'), department: text, location: text,
  previousSalary: amount, proposedSalary: amount, previousCtc: amount, proposedCtc: amount, budgetMin: amount, budgetMax: amount, vendorFee: amount,
  joiningDate: z.union([dated, z.literal('')]), hiringType: z.enum(['', 'Internal', 'External']), replacement: text, remarks: text,
} satisfies Record<keyof ApprovalDetails, z.ZodType>).superRefine((details, ctx) => {
  if (!(Number(details.proposedCtc) > 0)) ctx.addIssue({ code: 'custom', message: 'Enter the proposed annual CTC.' });
  if (details.budgetMax && Number(details.budgetMin) > Number(details.budgetMax)) ctx.addIssue({ code: 'custom', message: 'The budget minimum is above the maximum.' });
});
const channelsSchema = z.object({ email: z.boolean(), whatsapp: z.boolean() }).refine(c => c.email || c.whatsapp, 'Select Email or WhatsApp.');
const actions = z.discriminatedUnion('action', [
  z.object({ action: z.literal('request'), target: z.enum(['raiser', 'hr', 'tech']), reviewerId: z.uuid().optional(), details: detailsSchema, channels: channelsSchema }),
  z.object({ action: z.literal('share'), meetingUrl: z.url({ protocol: /^https$/ }).max(2048), breakup: z.record(z.string().max(60), z.number().min(0).max(1_000_000_000)), email: z.boolean() }),
  z.object({ action: z.literal('loi'), letter: z.string().trim().min(20).max(20_000), joiningDate: dated, channels: channelsSchema }),
]);

async function step(client: SupabaseClient, member: { id: string }, orgId: string, latest: string | null, action: string, by: Pick<Actor, 'id' | 'name'> | null, values: object) {
  return checked(await client.rpc('recruitment_candidate_step', {
    p_org: orgId, p_member: member.id, p_latest: latest, p_action: action, p_by: by?.id ?? null, p_name: by?.name ?? null, p_values: values,
  })) as string;
}

function reviewEmail(name: string, url: string, link = 'Open candidate profile') {
  return `<p>${esc(name)}</p><p><a href="${esc(url)}">${esc(link)}</a></p>`;
}

export async function approvalAction(client: SupabaseClient, orgId: string, by: Actor, body: Record<string, unknown>, deps: FlowDeps) {
  const parsed = actions.safeParse(body);
  if (!parsed.success) throw new CandidateActionError(400, parsed.error.issues[0]?.message ?? 'Check the form.');
  const input = parsed.data;
  const member = await memberFor(client, orgId, String(body.memberId));
  const expected = body.latestId == null ? null : String(body.latestId);
  const packet = checked(await client.from(TABLE).select(columns).eq('organization_id', orgId).eq('member_id', member.id)
    .order('created_at', { ascending: false }).order('id', { ascending: false }).limit(1).maybeSingle()) as unknown as PacketRow | null;
  if ((packet?.id ?? null) !== expected) throw new CandidateActionError(409, 'This request changed. Refresh the candidate profile.');
  const base = deps.appUrl;
  if (!base) throw new CandidateActionError(503, 'Set the app URL before sending recruitment links.');

  if (input.action === 'request') {
    if (member.stage !== 'pending_approval') throw new CandidateActionError(409, 'Move the candidate to Pending Approval first.');
    const req = checked(await client.from('recruitment_requisitions').select(reqColumns).eq('organization_id', orgId).eq('position_id', member.position_id)
      .eq('status', 'approved').is('deleted_at', null).order('created_at', { ascending: false }).limit(1).maybeSingle());
    const reviewer = input.target === 'raiser' ? (await people(client, req?.raised_by ? [req.raised_by] : []))[0]
      : (await approvalTeams(client, orgId))[input.target].find(user => user.id === input.reviewerId);
    if (!reviewer) throw new CandidateActionError(400, 'Choose an active test reviewer or link a requisition with a requester.');
    const token = newToken();
    const url = `${base}/api/recruitment/candidate-approval/${token}`;
    const deliver = await approvalDelivery(client, orgId, input.channels, reviewer, url, deps);
    await step(client, member, orgId, expected, 'request', by, { hash: hash(token), requisition: req?.id, reviewer: reviewer.id, reviewerName: reviewer.name, details: input.details });
    return { warnings: await deliver() };
  }

  if (!packet) throw new CandidateActionError(409, 'Request candidate approval first.');
  if (input.action === 'share') {
    const config = await loadRecruitmentConfig(client, orgId);
    const groups = breakupGroups(input.breakup, config.outreach.offer);
    const annual = groups.gross * 12 + groups.benefits.reduce((sum, [, value]) => sum + value, 0);
    if (groups.other.length || groups.net < 0 || Math.abs(annual - Number(packet.details.proposedCtc)) > 0.05) {
      throw new CandidateActionError(400, 'The annual calculator total must match the approved CTC. Check the earnings, deductions and benefits.');
    }
    const person = await contact(client, orgId, member.candidate_id);
    if (input.email && !person.email) throw new CandidateActionError(400, 'Add the candidate’s email address first.');
    const token = newToken();
    const url = `${base}/api/recruitment/salary-discussion/${token}`;
    await step(client, member, orgId, expected, 'share', by, { hash: hash(token), meetingUrl: input.meetingUrl, breakup: input.breakup });
    const warnings = [];
    if (input.email) {
      try { await deps.sendEmail(person.email!, 'Your salary discussion', reviewEmail('Your meeting link and salary annexure are ready.', url, 'View salary annexure and meeting')); }
      catch { warnings.push('Email failed. Copy the link to share it or try again.'); }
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
  const offerId = await step(client, member, orgId, expected, 'loi', by, { letter, joiningDate: input.joiningDate });
  const warnings: string[] = [];
  await releaseOffer(client, orgId, by, offerId, deps, input.channels, warnings);
  return { warnings };
}

async function contact(client: SupabaseClient, orgId: string, candidateId: string) {
  if (!await canContactCandidate(client, orgId, candidateId)) throw new CandidateActionError(409, 'Candidate contact is blocked.');
  const person = checked(await client.from('candidates').select('email,phone').eq('organization_id', orgId).eq('id', candidateId).maybeSingle());
  if (!person) throw new CandidateActionError(404, 'This candidate is unavailable.');
  return person;
}

async function approvalDelivery(client: SupabaseClient, orgId: string, channels: DeliveryChannels, reviewer: Awaited<ReturnType<typeof people>>[number], url: string, deps: FlowDeps) {
  if (channels.email && !reviewer.email) throw new CandidateActionError(400, 'This reviewer has no email address.');
  const phone = parsePhone(reviewer.phone ?? '').key;
  let whatsapp: Parameters<NonNullable<FlowDeps['sendWhatsApp']>>[0] | null = null;
  if (channels.whatsapp) {
    const config = await loadRecruitmentConfig(client, orgId);
    const t = config.outreach.templates.find(x => x.id === 'wa_candidate_approval' && x.channel === 'whatsapp');
    if (!phone || !deps.sendWhatsApp || !t?.campaign) throw new CandidateActionError(400, 'Set up the approval WhatsApp template and reviewer’s phone first.');
    const { params, gaps } = whatsappParams(t, { first_name: reviewer.name.split(' ')[0], full_name: reviewer.name, company: config.outreach.companyName, approval_link: url });
    if (gaps.length) throw new CandidateActionError(400, 'Complete the approval WhatsApp template first.');
    whatsapp = { phone: `91${phone}`, campaignName: t.campaign, templateParams: params, userName: reviewer.name };
  }
  return async () => {
    const warnings: string[] = [];
    if (channels.email) try { await deps.sendEmail(reviewer.email!, 'Candidate approval requested', reviewEmail('A candidate is awaiting your review.', url, 'Review candidate')); }
    catch { warnings.push('Approval email failed. You can resend the request from the profile.'); }
    if (whatsapp) try { if (!(await deps.sendWhatsApp!(whatsapp)).success) throw new Error(); }
    catch { warnings.push('Approval WhatsApp failed. You can resend the request from the profile.'); }
    return warnings;
  };
}

export async function approvalLetter(client: SupabaseClient, orgId: string, memberId: string, by: Actor) {
  const member = await memberFor(client, orgId, memberId);
  if (member.stage !== 'salary_completed') throw new CandidateActionError(409, 'Complete the salary discussion before opening the LOI.');
  const row = checked(await client.from(TABLE).select('id,details,salary_response').eq('organization_id', orgId).eq('member_id', memberId)
    .order('created_at', { ascending: false }).order('id', { ascending: false }).limit(1).maybeSingle());
  if (!row || row.salary_response !== 'agreed') throw new CandidateActionError(409, 'The candidate must agree to the salary first.');
  const saved = checked(await client.from('recruitment_offers').select('letter,joining_date').eq('organization_id', orgId).eq('candidate_approval_id', row.id).maybeSingle());
  const config = await loadRecruitmentConfig(client, orgId);
  const d = row.details as ApprovalDetails;
  const values: Record<string, string | null> = { candidate_name: d.candidateName, role: d.profile, company: config.outreach.companyName, location: d.location,
    ctc: lpa(Number(d.proposedCtc)), joining_date: d.joiningDate, recruiter_name: by.name };
  return { letter: saved?.letter ?? (config.offerLetter || DEFAULT_OFFER_LETTER).replace(/\{\{\s*([a-z_]+)\s*\}\}/g, (all, key: string) => values[key] || all),
    joiningDate: saved?.joining_date ?? d.joiningDate };
}

export async function openApprovalLink(client: SupabaseClient, token: string, kind: 'review' | 'salary') {
  if (!validToken(token)) return null;
  const row = checked(await client.from(TABLE).select(columns).eq(kind === 'review' ? 'review_hash' : 'salary_hash', hash(token)).maybeSingle()) as unknown as PacketRow | null;
  if (!row || !(Date.parse((kind === 'review' ? row.review_expires_at : row.salary_expires_at) ?? '') > Date.now())) return null;
  const latest = checked(await client.from(TABLE).select('id').eq('organization_id', row.organization_id).eq('member_id', row.member_id)
    .order('created_at', { ascending: false }).order('id', { ascending: false }).limit(1).maybeSingle());
  if (latest?.id !== row.id) return null;
  const member = await memberFor(client, row.organization_id, row.member_id);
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
    const { hr } = await approvalTeams(client, row.organization_id);
    const url = `${deps.appUrl}/recruitment?view=pipeline&position=${member.position_id}`;
    const title = `${message} · ${row.details.candidateName}`;
    const attempts = await Promise.allSettled([
      ...hr.filter(u => u.email).map(u => deps.sendEmail(u.email!, title, reviewEmail(title, url))),
      deps.notifyInApp?.(hr.map(u => u.id), { organizationId: row.organization_id, title: message, message: `${row.details.candidateName} · ${row.details.profile}`, deepLink: `/recruitment?view=pipeline&position=${member.position_id}` }),
    ]);
    if (attempts.some(attempt => attempt.status === 'rejected')) console.error('[candidates] Some approval notifications failed');
  } catch { console.error('[candidates] Could not notify HR about the candidate response'); }
  return message;
}
