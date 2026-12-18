import { channelEnabled } from "./hrms-notifications";
import { workflowCopy } from './workflow-email';
import { loadRecruitmentConfig } from './requisitions';
import { randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { AiSensyService, type AiSensySendResult, type AiSensyTemplateOptions } from '@/backend/services/AiSensyService';
import { loadBlacklist, recordAction, type Actor } from './actions';
import { saveEmailDraft, sendEmail } from './email';
import { parsePhone } from './normalize';
import { CandidateActionError, getRecord } from './records';

const TABLE = 'candidate_assessment_invites';
/** Owner 2026-11-24: the approved template in use is v2 (same four parameters: first name, title, minutes, link). */
export const ASSESSMENT_CAMPAIGN = 'candidate_assessment_invite_v2';
export interface AssessmentChoice { id: string; title: string; duration: number; url: string }
export interface AssessmentInvite { id: string; test_id: string; channel: 'email' | 'whatsapp'; status: 'sending' | 'sent' | 'failed' | 'unknown'; recipient: string; error: string | null; mail_id: string | null }
function check(error: { code?: string; message?: string } | null) {
  if (!error) return;
  if (['42P01', '42703', 'PGRST204', 'PGRST205'].includes(error.code ?? '')) throw new CandidateActionError(503, 'Assessment sending needs database migration 20261122000005_candidate_assessments.sql.');
  throw new CandidateActionError(500, 'Could not save the assessment invitation. Refresh before trying again.');
}
export function assessmentMessage(name: string, test: AssessmentChoice) {
  return `Hello ${name},\n\nPlease complete the ${test.title} assessment (${test.duration} minutes):\n${test.url}\n\nOpen the link and enter your name and email to begin.\n\nAutopilot Offices Recruitment Team`;
}
export async function assessmentChoices(db: SupabaseClient, orgId: string, appUrl: string): Promise<AssessmentChoice[]> {
  const { data, error } = await db.from('proctor_tests').select('id, title, duration_minutes, public_token').eq('organization_id', orgId).eq('is_active', true).order('created_at', { ascending: false });
  check(error);
  return (data ?? []).filter(t => t.public_token).map(t => ({ id: t.id, title: t.title, duration: t.duration_minutes, url: `${appUrl.replace(/\/$/, '')}/t/${encodeURIComponent(t.public_token)}` }));
}
export async function assessmentReceipts(db: SupabaseClient, orgId: string, applicationId: string) {
  const record = await getRecord(db, orgId, applicationId);
  const { data, error } = await db.from(TABLE).select('id, test_id, channel, status, recipient, error, mail_id').eq('organization_id', orgId).eq('candidate_id', record.candidateId);
  check(error);
  return (data ?? []) as AssessmentInvite[];
}
/** One assessment attempt by this candidate (owner 2026-12-08: results shown in the candidate's Assignments tab). */
export interface AssessmentResult {
  id: string; testTitle: string; attemptNo: number; status: string; startedAt: string; endedAt: string | null; terminationReason: string | null;
  score: number | null; total: number | null; sections: { title: string; score: number; total: number }[]; flags: number;
}

/**
 * The candidate's attempts at the organisation's assessments. A candidate opens the shared link and enters their own
 * email, so attempts are matched on the email address on the candidate record.
 */
export async function assessmentResults(db: SupabaseClient, orgId: string, applicationId: string): Promise<AssessmentResult[]> {
  const record = await getRecord(db, orgId, applicationId);
  const email = record.email?.trim();
  if (!email) return [];
  const { data, error } = await db.from('proctor_attempts')
    .select('id, test_id, attempt_no, status, started_at, ended_at, termination_reason, score, total, section_scores, ai_flags')
    .eq('organization_id', orgId).ilike('candidate_email', email.replace(/[\\%_]/g, m => `\\${m}`))
    .order('started_at', { ascending: false }).limit(50);
  if (error) { console.error('[candidates] Could not read assessment results', error.code); return []; }
  const testIds = [...new Set((data ?? []).map(row => row.test_id as string))];
  const { data: tests } = testIds.length ? await db.from('proctor_tests').select('id, title, sections').eq('organization_id', orgId).in('id', testIds) : { data: [] };
  return (data ?? []).map(row => {
    const test = (tests ?? []).find(t => t.id === row.test_id);
    const titles = new Map(((Array.isArray(test?.sections) ? test.sections : []) as { key?: string; title?: string }[]).map(sec => [sec.key, sec.title]));
    const scores = (row.section_scores ?? {}) as Record<string, { score: number; total: number }>;
    return {
      id: row.id, testTitle: test?.title ?? 'Assessment', attemptNo: row.attempt_no ?? 1, status: row.status, startedAt: row.started_at,
      endedAt: row.ended_at, terminationReason: row.termination_reason, score: row.score, total: row.total, flags: row.ai_flags ?? 0,
      sections: Object.entries(scores).map(([key, v]) => ({ title: titles.get(key) || key, score: v.score, total: v.total })),
    };
  });
}

export interface AssessmentSendDeps {
  whatsapp: (input: AiSensyTemplateOptions) => Promise<AiSensySendResult>;
  email: (input: { id: string; connectionId: string; candidateId: string; subject: string; body: string; action: {url: string; label: string} }) => Promise<{ status: string; error?: string | null }>;
}
const Send = z.object({ applicationId: z.string().uuid(), testId: z.string().uuid(), channel: z.enum(['email', 'whatsapp']), connectionId: z.string().uuid().optional() });

export async function sendAssessment(db: SupabaseClient, orgId: string, by: Actor, input: unknown, appUrl: string, deps?: AssessmentSendDeps): Promise<AssessmentInvite> {
  const parsed = Send.safeParse(input);
  if (!parsed.success) throw new CandidateActionError(400, 'Choose a candidate, an assessment and how to send it.');
  const s = parsed.data;
  const record = await getRecord(db, orgId, s.applicationId);
  const test = (await assessmentChoices(db, orgId, appUrl)).find(t => t.id === s.testId);
  if (!test) throw new CandidateActionError(404, 'This assessment is unavailable. Choose an active assessment from your organisation.');
  if (await loadBlacklist(db, orgId, record.candidateId)) throw new CandidateActionError(409, 'This candidate is blacklisted. No invitation will be sent.');
  const phone = parsePhone(record.phone).key;
  const { outreach } = await loadRecruitmentConfig(db, orgId);
  if (!channelEnabled(outreach,'assessment',s.channel)) throw new CandidateActionError(409,'This assessment channel is disabled in HR Configs.');
  const recipient = s.channel === 'email' ? record.email : phone ? `91${phone}` : null;
  if (!recipient || (s.channel === 'email' && !z.string().email().safeParse(recipient).success)) throw new CandidateActionError(400, s.channel === 'email' ? 'Add a valid candidate email first.' : 'Add a valid Indian mobile number first.');
  if (s.channel === 'email' && !s.connectionId) throw new CandidateActionError(400, 'Choose a connected recruitment mailbox.');
  const prior = await db.from(TABLE).select('*').eq('organization_id', orgId).eq('candidate_id', record.candidateId).eq('test_id', test.id).eq('channel', s.channel).maybeSingle();
  check(prior.error);
  // shortcut: one successful invitation per test/channel; add explicit resends if retake invitations are needed.
  if (prior.data && prior.data.status !== 'failed') return prior.data as AssessmentInvite;
  const id = prior.data?.id ?? randomUUID();
  const mailId = s.channel === 'email' ? randomUUID() : null;
  const values = { status: 'sending', recipient, error: null, mail_id: mailId, created_by: by.id, updated_at: new Date().toISOString() };
  const claim = prior.data
    ? await db.from(TABLE).update(values).eq('organization_id', orgId).eq('id', id).eq('status', 'failed').select('*').maybeSingle()
    : await db.from(TABLE).insert({ ...values, id, organization_id: orgId, candidate_id: record.candidateId, application_id: record.id, test_id: test.id, channel: s.channel }).select('*').single();
  if (claim.error?.code === '23505' || (!claim.error && !claim.data)) throw new CandidateActionError(409, 'This invitation is already being sent. Refresh to see its status.');
  check(claim.error);
  const senders: AssessmentSendDeps = deps ?? {
    whatsapp: o => AiSensyService.sendTemplate(o),
    email: async d => {
      const draft = await saveEmailDraft(db, orgId, by.id, d);
      const sent = await sendEmail(db, orgId, by.id, draft.message.id, draft.message.updated_at, undefined, d.action);
      return { status: sent.message.status, error: sent.message.last_error };
    },
  };
  let status: AssessmentInvite['status'] = 'unknown';
  let error: string | null = null;
  try {
    if (s.channel === 'email') {
      const copy = workflowCopy(outreach, 'email_assessment', { event_subject: `Assessment: ${test.title}`,
        event_details: assessmentMessage(record.fullName, test), candidate_name: record.fullName, role: record.role, action_link: test.url });
      const result = await senders.email({ id: mailId!, connectionId: s.connectionId!, candidateId: record.candidateId,
        subject: copy.subject, body: copy.body, action: { url: test.url, label: copy.buttonLabel || 'Start assessment' } });
      status = result.status === 'sent' ? 'sent' : result.status === 'failed' ? 'failed' : 'unknown';
      error = result.error ?? null;
    } else {
      const result = await senders.whatsapp({ phone: recipient, campaignName: process.env.AISENSY_CANDIDATE_ASSESSMENT_CAMPAIGN?.trim() || ASSESSMENT_CAMPAIGN, userName: record.fullName,
        templateParams: [record.fullName.trim().split(/\s+/)[0], test.title.replace(/\s+/g, ' ').trim(), String(test.duration), test.url] });
      status = result.success ? 'sent' : result.ambiguous ? 'unknown' : 'failed';
      error = result.success ? null : result.error ?? 'WhatsApp did not confirm sending.';
    }
  } catch (e) {
    status = e instanceof CandidateActionError && e.status < 500 ? 'failed' : 'unknown';
    error = status === 'failed' && e instanceof Error ? e.message : 'Sending was not confirmed. Check Zoho Sent or AiSensy delivery before sending another invitation.';
  }
  const saved = await db.from(TABLE).update({ status, error, updated_at: new Date().toISOString() }).eq('organization_id', orgId).eq('id', id).select('*').single();
  check(saved.error);
  if (status === 'sent') await recordAction(db, orgId, by, { candidateId: record.candidateId, applicationId: record.id, action: 'outreach_sent', remark: `Assessment "${test.title}" sent by ${s.channel}.`, meta: { kind: 'assessment_invite', testId: test.id, channel: s.channel, invitationId: id, mailId } });
  return saved.data as AssessmentInvite;
}
