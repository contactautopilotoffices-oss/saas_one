import { RECOMMENDATION_LABELS, type Recommendation } from './types';
import { z } from 'zod';

export const defaultEmail = {
  subject: 'Interview scheduled · {{candidate}}',
  body: "Please review the details of {{candidate}}'s upcoming interview for the {{role}} position.",
  buttonLabel: 'View interview details',
};
export const fields = {
  candidate: 'Candidate name',
  role: 'Role',
  department: 'Department',
  round: 'Round',
  date: 'Date',
  time: 'Time',
  interview_time: 'Date & time',
  interviewer: 'Interviewer',
  format: 'Format',
  interview_link: 'Interview link',
};
export const defaultWhatsApp = 'Sign in below to view the interview details, candidate CV and job description.';
export const updateTemplate = `Hello {{1}},

A candidate interview has been {{2}}.

*Candidate name:* {{3}}
*Position and department:* {{4}}
*Interview round and format:* {{5}}
*Date and time:* {{6}}
*Interviewer:* {{7}}

{{8}}

Autopilot Offices Recruitment Team`;
export const whatsappLimit = 800;
const text = z
  .string()
  .trim()
  .min(1)
  .refine(
    (value) => !/{{|}}/.test(value.replace(/{{(\w+)}}/g, (match, key) => (Object.hasOwn(fields, key) ? '' : match))),
    'Check the template placeholders.',
  );
export const emailSchema = z.object({
  subject: text.max(200).regex(/^[^\r\n]+$/),
  body: text.max(3000),
  buttonLabel: text.max(80).regex(/^[^\r\n]+$/),
});
export const whatsappSchema = text
  .max(whatsappLimit)
  .refine((s) => s.split('{{interview_link}}').length <= 2, 'Use the interview link only once.');
export type LeadershipOptions = { extraIds: string[]; email?: typeof defaultEmail; whatsapp?: string };

type Details = { candidate: string; rows: string[][] };
function fill(copy: Details, url: string, text: string) {
  const [role, department, round, interview_time, interviewer, format] = copy.rows.map(([, value]) => value);
  const [date, time] = interview_time.split(' at ');
  const values: Record<keyof typeof fields, string> = {
    candidate: copy.candidate,
    role,
    department,
    round,
    interview_time,
    interviewer,
    format,
    date,
    time,
    interview_link: url,
  };
  return text
    .trim()
    .replace(/{{(\w+)}}/g, (match, key: keyof typeof fields) =>
      Object.hasOwn(fields, key) ? values[key] || 'To be confirmed' : match,
    );
}
export function renderEmail(copy: Details, template: typeof defaultEmail, url = '[Secure link]') {
  return {
    title: fill(copy, url, template.subject).replace(/[\r\n]+/g, ' '),
    body: fill(copy, url, template.body),
    link: fill(copy, url, template.buttonLabel),
    rows: copy.rows,
  };
}

export function whatsappParams(copy: Details, name: string, template: string, event = 'Scheduled') {
  const [role, department, round, when, interviewer, mode] = copy.rows.map(([, value]) => value);
  const note = fill(copy, 'the View Interview Details button', template);
  return [name.trim().slice(0, 64) || 'Team member', event.toLowerCase(), copy.candidate,
    role + ' (' + department + ')', round + ' - ' + mode, when, interviewer, note].map(value => value?.trim().replace(/\s+/g, ' ') || 'To be confirmed');
}

export function whatsappPreview(params: string[]) {
  return updateTemplate.replace(/{{(\d+)}}/g, (_, i) => params[Number(i) - 1]);
}

export function validWhatsApp(copy: Details, template: string) {
  return whatsappSchema.safeParse(template).success &&
    whatsappPreview(whatsappParams(copy, 'x'.repeat(64), template)).length <= 1024;
}

type ReportCard = {
  panel_name: string;
  overall: number | null;
  recommendation: string | null;
  comments: string | null;
};

export function reportWhatsAppParams(
  recipient: string, candidate: string, role: string, department: string | null,
  round: string, panel: ReportCard[], interviewId: string,
) {
  const evaluations = panel.map(card => [
    card.panel_name,
    card.overall == null ? 'Not rated' : card.overall + '/5',
    RECOMMENDATION_LABELS[card.recommendation as Recommendation] || 'No recommendation',
  ].join(' - '));
  const remarks = panel.flatMap(card => {
    const comment = card.comments?.trim();
    return comment ? [panel.length > 1 ? card.panel_name + ': ' + comment : comment] : [];
  });
  // Leave room for the fixed template text. The full scorecards remain in the report.
  const short = (value: string, max: number) => {
    const line = value.trim().replace(/\s+/g, ' ');
    return line.length <= max ? line : line.slice(0, max - 1).trimEnd() + '\u2026';
  };
  const details = [
    short(recipient || 'Team member', 64), short(candidate, 80),
    short(department ? role + ' (' + department + ')' : role, 110), short(round || 'Interview', 40),
    short(evaluations.join(' | '), 300),
  ];
  const remaining = 720 - details.join('').length;
  return [...details, short(remarks.join(' | ') || 'No additional remarks provided.', remaining), interviewId];
}
