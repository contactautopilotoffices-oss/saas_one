import { escapeReviewText as esc } from './review-page';
import { validUrl } from './workflow-email';
import { RECOMMENDATION_LABELS, type Recommendation } from './types';

type Card = { panel_name: string; overall: number | null; recommendation: string | null };
export function reportCopy(title: string, department: string, round: string, panel: Card[], summary: string) {
  const scores = panel.flatMap((c) => (c.overall == null ? [] : [Number(c.overall)]));
  const average = scores.length
    ? Number((scores.reduce((a, b) => a + b, 0) / scores.length).toFixed(1)) + '/5'
    : 'Pending';
  return {
    title,
    link: 'View Interview Report',
    rows: [
      ['Department', department],
      ['Round', round],
      ['Overall score', average],
      ...panel.map((c) => [
        c.panel_name,
        [
          c.overall != null ? c.overall + '/5' : '',
          RECOMMENDATION_LABELS[c.recommendation as Recommendation] || 'No recommendation',
        ]
          .filter(Boolean)
          .join(' · '),
      ]),
    ],
    summary: summary.length > 240 ? summary.slice(0, 237).trimEnd() + '…' : summary,
  };
}

export function leadershipEmail(
  company: string,
  copy: { title: string; link: string; rows: string[][]; body?: string; summary?: string },
  url: string,
) {
  if (!validUrl(url) || !/^https?:\/\//i.test(url)) throw Error('Invalid interview link');
  const rows = copy.rows
    .filter(([, v]) => v)
    .map(
      ([k, v]) =>
        `<tr><td style="width:35%;padding:7px 10px 7px 0;color:#626965;vertical-align:top">${esc(k)}</td><td style="padding:7px 0;font-weight:bold">${esc(v)}</td></tr>`,
    )
    .join('');
  return `<div style="background:#f5f6f4;padding:24px 10px;font:15px/1.5 Arial,sans-serif;color:#222624;overflow-wrap:anywhere">
<div style="max-width:540px;margin:auto;background:white;padding:24px;border:1px solid #e1e5e1;border-radius:16px">
<div style="font-size:13px;font-weight:bold;color:#29624c">${esc(company)} · Recruitment</div>
<h2 style="margin:14px 0 18px;font-size:22px;line-height:1.3">${esc(copy.title)}</h2>
${copy.body ? '<p>' + esc(copy.body).replace(/\r?\n/g, '<br>') + '</p>' : ''}
<table role="presentation" style="border-collapse:collapse;width:100%;font:inherit;border-top:1px solid #e3e6e4;border-bottom:1px solid #e3e6e4">${rows}</table>
${copy.summary ? '<p>' + esc(copy.summary) + '</p>' : ''}
<a style="display:inline-block;background:#232526;color:white;padding:13px 18px;border-radius:9px;text-decoration:none;font-weight:bold;margin-top:18px" href="${esc(url)}">${esc(copy.link)}</a>
<div style="font-size:13px;color:#626965;margin-top:14px">Sign in to view the full details, CV and job description.</div></div></div>`;
}
