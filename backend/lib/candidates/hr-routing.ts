import type { SupabaseClient } from '@supabase/supabase-js';
import type { OrgPerson } from './org-workflow';
import { notificationEvents } from './hrms-notifications';

export const hrEvents = {
  hr_exit_approvals: 'Exit approvals',
  hr_exit_tasks: 'Exit tasks',
  leadership: 'Department interview updates and reports',
  scorecard_submitted: 'Completed interview reports',
  rsvp_declined: 'Candidate declined an interview',
  interview_outcome: 'Interview outcome reminders',
  interview_escalation: 'Interview escalations',
  scorecard_overdue: 'Overdue scorecards',
  approval_response: 'Candidate approval responses',
  stakeholder_update: 'Candidate status updates',
  onboarding_ready: 'Ready for onboarding',
  joining_dropped: 'Candidate did not join',
  offer_accepted: 'Offer accepted',
  offer_approved: 'Offer approved',
  offer_revision: 'Offer revision',
  offer_declined: 'Offer declined',
  offer_approval_overdue: 'Overdue offer approval',
  release_escalation: 'Offer release escalations',
  release_reminder: 'Offer release reminders',
  offer_unanswered: 'Unanswered offers',
  joining_followup: 'Joining follow-ups',
  contact_overdue: 'Overdue candidate contact',
  contact_escalation: 'Candidate contact escalations',
  joining_soon: 'Upcoming joining dates',
  joining_confirm: 'Joining confirmation',
  integration_alert: 'Recruitment integration alerts',
  ...Object.fromEntries(
    notificationEvents
      .filter((e) => e.group === 'HR tickets' || e.group === 'Recruitment follow-ups' || e.group === 'Hiring requests')
      .map((e) => [e.key, e.label]),
  ),
};
export type Routing = { approvers: string[]; overrides: string[] };
export type HrRules = { routes: Record<string, Routing>; muted: Record<string, string[]> };
export const departmentKey = (name?: string | null) => name?.trim().toLowerCase() ?? '';
export const permits = (rules: HrRules, id: string, event: string) => !rules.muted[id]?.includes(event);
export function leaders(people: OrgPerson[], hod: string | null | undefined, override: string[]) {
  const active = people.filter((p) => p.login_active && p.user_id);
  const head = active.find((p) => p.user_id === hod);
  const manager = head && active.find((p) => p.id === head.manager_id);
  const ids = override.length ? override : [head?.user_id, manager?.user_id];
  return [...new Set(ids)].flatMap((id) => {
    const p = active.find((x) => x.user_id === id);
    return id && p ? [{ id, name: p.name }] : [];
  });
}
export async function loadHrRules(db: SupabaseClient, org: string) {
  const { data, error } = await db
    .from('organization_settings')
    .select('recruitment_config')
    .eq('organization_id', org)
    .maybeSingle();
  if (error) throw error;
  return (data?.recruitment_config?.hrRules ?? { routes: {}, muted: {}, revision: 0 }) as HrRules & {
    revision: number;
  };
}
export async function mutedEmails(db: SupabaseClient, rules: HrRules, event: string) {
  const ids = Object.keys(rules.muted).filter((id) => !permits(rules, id, event));
  const emails = new Set<string>();
  if (ids.length) {
    const users = await db.from('users').select('email').in('id', ids);
    if (users.error) throw users.error;
    for (const u of users.data) if (u.email) emails.add(u.email.trim().toLowerCase());
  }
  return emails;
}
export async function logDelivery(
  db: SupabaseClient,
  org: string,
  candidate: string,
  channel: string,
  recipient: string,
  event: string,
  ok: boolean,
  position?: string | null,
) {
  const label = channel === 'app' ? 'In-app' : channel === 'whatsapp' ? 'WhatsApp' : 'Email';
  try {
    const { error } = await db.from('candidate_actions').insert({
      organization_id: org,
      candidate_id: candidate,
      position_id: position ?? null,
      action: 'remark',
      created_by_name: 'Recruitment',
      to_value: label + (ok ? ' sent' : ' failed'),
      remark: [label + (ok ? ' sent to ' : ' failed for ') + recipient, event].join(' · '),
      meta: { kind: 'delivery', channel, event, recipient, ok },
    });
    if (error) console.error('[recruitment] delivery audit failed', error.code);
  } catch {
    console.error('[recruitment] delivery audit unavailable');
  }
}
