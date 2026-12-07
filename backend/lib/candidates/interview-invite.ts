import { fillTemplate, guidelinesLine, whatsappParams, type OutreachSettings } from './outreach-settings';
import { channelEnabled } from './hrms-notifications';

/** "2026-11-21T11:00" (India time) as an instant. */
export function istInstant(local: string): Date {
  return new Date(`${local}:00+05:30`);
}

/** "Fri, 21 Nov 2026 at 11:00 am (IST)". */
export function istLabel(local: string): string {
  // Built by hand: the runtime's own date formatting differs between machines (commas, "am" or "AM").
  const d = new Date(istInstant(local).getTime() + 330 * 60_000);
  const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const h = d.getUTCHours();
  const time = `${h % 12 || 12}:${String(d.getUTCMinutes()).padStart(2, "0")} ${h < 12 ? "am" : "pm"}`;
  return `${DAYS[d.getUTCDay()]}, ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()} at ${time} (IST)`;
}

export function inviteSettings(settings: OutreachSettings, recruiter: string | null) {
  return { company: settings.companyName, companyProfile: settings.companyProfileUrl, recruiter,
    online: guidelinesLine(settings.interview.guidelinesOnline), inPerson: guidelinesLine(settings.interview.guidelinesInPerson),
    whatsapp: settings.templates.find(t => t.id === settings.interview.inviteTemplateId && t.channel === 'whatsapp'),
    email: settings.templates.find(t => t.id === 'email_interview_invite' && t.channel === 'email'),
    emailEnabled: channelEnabled(settings, 'interview_invite', 'email'), whatsappEnabled: channelEnabled(settings, 'interview_invite', 'whatsapp') };
}

export function candidateInvite(settings: ReturnType<typeof inviteSettings>, name: string, role: string, round: string, at: string,
  online: boolean, venue: string | null, page: string | null, join: string | null) {
  const label = istLabel(at), first = name.trim().split(/\s+/)[0] || 'there';
  const where = online ? `Join the video call here: ${join}` : `Please come to: ${venue || 'our office'}`;
  const values = { first_name: first, full_name: name, role, round, company: settings.company, interview_time: label,
    interview_page: page || join || settings.companyProfile, location: venue };
  const waValues = { ...values, recruiter_name: settings.recruiter, company_profile: settings.companyProfile,
    guidelines: online ? settings.online : settings.inPerson };
  const t = settings.whatsapp, params = t && page ? whatsappParams(t, waValues) : null;
  const configured = t && params && !params.gaps.length;
  return { values, where, campaign: configured ? t.campaign : null,
    params: configured ? params.params : [first, round, role, label, where].map(v => v.replace(/\s+/g, ' ').trim()),
    whatsapp: configured ? fillTemplate(t.body, waValues).text : [first, round, role, label, where].join(' · '),
    email: settings.email && { subject: fillTemplate(settings.email.subject ?? '', values).text, body: fillTemplate(settings.email.body, values).text,
      button: settings.email.buttonLabel || 'View interview details' } };
}
