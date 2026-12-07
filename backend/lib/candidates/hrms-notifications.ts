import { z } from 'zod';

export const deliveryChannels = ['app', 'email', 'whatsapp'] as const;
type Channel = (typeof deliveryChannels)[number];
export type DisabledNotifications = Record<string, Channel[]>;
export type NotificationEvent = { key: string; label: string; group: string; channels: readonly Channel[] };

function group(name: string, channels: readonly Channel[], keys: string, prefix = ''): NotificationEvent[] {
  return keys
    .split(' ')
    .map((id) => ({ key: prefix + id, label: labels[id] ?? id.replaceAll('_', ' '), group: name, channels }));
}
const labels: Record<string, string> = {
  director_interview_report: 'Completed interview report to directors',
  application_unanswered: 'Job application unanswered after three hours',
  scorecard_submitted: 'Completed interview report to HR, direct manager and HOD',
  raised: 'Request submitted',
  resubmitted: 'Corrections resubmitted',
  awaiting: 'Advanced to the next approver',
  manager_approved: 'Manager approved',
  hod_approved: 'Department head approved',
  hr_head_approved: 'HR approved and sent for director review',
  sla_warning: 'Ticket approaching its deadline',
  sla_breached: 'Ticket deadline missed',
  sent_back: 'Sent back for changes',
  on_hold: 'Placed on hold',
  still_needed: 'Requester confirmed role is needed',
  role_opened: 'Position opened',
  approval_sla: 'Overall approval overdue',
  escalation_72: 'Approval overdue',
  reminder_24: 'First approval reminder',
  reminder_48: 'Second approval reminder',
  hold_15: 'First hold reminder',
  hold_20: 'Second hold reminder',
  hold_25: 'Hold escalation',
  unassigned_48: 'Position still needs a recruiter',
  shortlisted: 'Candidate shortlisted',
  not_shortlisted: 'Candidate declined',
  stage_update: 'Pipeline stage update',
  campaign_manual: 'Manual candidate outreach',
  campaign_auto: 'Automatic candidate outreach',
  loi: 'Letter of intent',
  mailbox_message: 'Recruitment mailbox correspondence',
  test_approval: 'Test approval request',
  rsvp_declined: 'Candidate declined interview',
  onboarding_document_welcome: 'Onboarding document invitation',
  onboarding_document_reminder: 'Onboarding document reminder',
  onboarding_document_correction: 'Onboarding document correction requested',
  created_submitter_v2: 'Ticket received',
  assigned_handler_v2: 'Handler assigned',
  escalated_handler: 'Ticket escalated',
  resolved_ack: 'Resolution awaiting acknowledgement',
  acknowledged_closed: 'Resolution acknowledged',
  reportee_alert: 'Reportee assigned',
  approvals: 'Exit approval requested',
  tasks: 'Exit task due',
};
const email = ['email'] as const,
  mailApp = ['app', 'email'] as const,
  both = ['email', 'whatsapp'] as const;
export const notificationEvents = [
  ...group(
    'Hiring requests',
    deliveryChannels,
    'raised resubmitted awaiting manager_approved hod_approved hr_head_approved sent_back on_hold resumed withdrawn approved rejected role_opened still_needed reminder_24 reminder_48 approval_sla escalation_72 hold_15 hold_20 hold_25 unassigned_48',
    'request_',
  ),
  ...group(
    'Recruitment follow-ups',
    mailApp,
    'ageing_director jd_posting first_profiles round_scheduling screening shortlist selection ageing_weekly recruiter_daily',
    'followup_',
  ),
  ...group(
    'Recruitment',
    email,
    'interview_outcome interview_escalation scorecard_overdue rsvp_declined offer_approval offer_revision offer_approved offer_declined offer_accepted offer_approval_overdue release_escalation release_reminder offer_unanswered joining_followup contact_escalation contact_overdue joining_soon joining_confirm recruiter_assigned onboarding_checklist onboarding_document_welcome onboarding_document_reminder onboarding_document_correction mailbox_message salary_discussion final_offer joining_instructions',
  ),
  ...group(
    'Recruitment',
    both,
    'panel_cancelled panel_rescheduled panel_reminder panel_invite scorecard_request candidate_approval test_approval loi interview_invite interview_reminder interview_rescheduled interview_cancelled offer_reminder assessment screening prejoining stage_update campaign_manual campaign_auto',
  ),
  ...group(
    'Recruitment',
    mailApp,
    'scorecard_reminder integration_alert onboarding_ready joining_dropped approval_response',
  ),
  ...group('Recruitment', deliveryChannels, 'scorecard_submitted director_interview_report stakeholder_update'),
  ...group('Recruitment',['app'],'application_unanswered'),
  ...group('Recruitment', ['whatsapp'], 'assignment shortlisted not_shortlisted screening_reminder'),
  ...group(
    'HR tickets',
    deliveryChannels,
    'created_submitter_v2 assigned_handler_v2 escalated_handler status_updated comment_added resolved_ack acknowledged_closed reportee_alert sla_warning',
    'hr_ticket_',
  ),
  ...group('HR tickets', ['whatsapp'], 'sla_breached', 'hr_ticket_'),
  ...group('HR tickets', ['app'], 'internal_note', 'hr_ticket_'),
  ...group('Exit management', ['app'], 'approvals tasks', 'hr_exit_'),
];
const index = new Map(notificationEvents.map((e) => [e.key, e]));
export const disabledSchema = z
  .record(z.string(), z.array(z.enum(deliveryChannels)).max(3))
  .refine(
    (rules) =>
      Object.entries(rules).every(
        ([key, values]) => index.has(key) && values.every((c) => index.get(key)!.channels.includes(c)),
      ),
    'Unknown event or delivery channel.',
  );
export const allowsChannel = (rules: DisabledNotifications | undefined, event: string, channel: Channel) =>
  !(rules?.[event] ?? defaultDisabled(event)).includes(channel);
export const defaultDisabled = (event: string): readonly Channel[] => event === 'director_interview_report' ? deliveryChannels : [];

// The runtime policy belongs to Tech's settings and must never be serialized by the outreach settings editor.
export const notificationPolicy = Symbol('HRMS notification settings');
export function channelEnabled(settings: object, event: string, channel: Channel) {
  return allowsChannel(
    (settings as { [notificationPolicy]?: DisabledNotifications })[notificationPolicy],
    event,
    channel,
  );
}
