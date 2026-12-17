import { istLabel } from './interview-invite';

export type Audience = { id: string; name: string; email: boolean; whatsapp: boolean };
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
  const whatsapp = (name: string, url: string) =>
    [
      name || 'Team member',
      event,
      candidate,
      role,
      at ? istLabel(at) : 'Choose time',
      [round, department, panel, mode === 'online' ? 'Video interview' : venue || 'In person']
        .filter(Boolean)
        .join(' · ')
        .slice(0, 600) +
        ' · ' +
        url,
    ].map((s) => s.replace(/\s+/g, ' ').slice(0, 850));
  return {
    title,
    details,
    whatsapp,
    link: 'View Interview Details',
    rows: [
      ['Role', role],
      ['Department', department],
      ['Round', round],
      ['When', at ? istLabel(at) : 'Choose time'],
      ['Interviewer', panel || 'To be confirmed'],
      ['Format', mode === 'online' ? 'Video interview' : venue || 'In person'],
    ],
  };
}
export function reportReady(submitted: boolean[], analysis: unknown) {
  return Boolean(analysis) && submitted.length > 0 && submitted.every(Boolean);
}
