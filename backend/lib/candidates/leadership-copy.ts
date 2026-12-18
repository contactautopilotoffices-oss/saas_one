import { istLabel } from './interview-invite';

export type Audience = {
  id: string;
  name: string;
  department: string | null;
  designation: string | null;
  automatic: boolean;
  email: boolean;
  whatsapp: boolean;
};
export function leadershipCopy(
  event: string,
  candidate: string,
  role: string,
  department: string,
  round: string,
  at: string,
  panel: string,
  mode: string,
  venue?: string | null,
) {
  const title = 'Interview ' + event.toLowerCase() + ' · ' + candidate;
  const details = [
    role,
    department,
    round,
    at ? istLabel(at) : 'Choose time',
    mode === 'online' ? 'Video interview' : venue || 'In person',
    'Interviewer: ' + (panel || 'To be confirmed'),
  ]
    .filter(Boolean)
    .join(' · ');
  const rows = [
    ['Role', role],
    ['Department', department || 'To be confirmed'],
    ['Round', round],
    ['When', at ? istLabel(at) : 'Choose time'],
    ['Interviewer', panel || 'To be confirmed'],
    ['Format', mode === 'online' ? 'Video interview' : venue || 'In person'],
  ];
  return {
    candidate,
    title,
    details,
    link: 'View Interview Details',
    rows,
  };
}
export function reportReady(submitted: boolean[], analysis: unknown) {
  return Boolean(analysis) && submitted.length > 0 && submitted.every(Boolean);
}
