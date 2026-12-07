import { parseInline } from '@/frontend/components/hr-assistant/formatAnswer';
import type { PublicInterview } from './interview-page';
import { escapeReviewText as escape } from './review-page';
import { renderPdf } from '../reports/taskManagerUsage/renderPdf';

export function interviewJdPdf(page: Pick<PublicInterview, 'role' | 'location' | 'department' | 'summary' | 'jd'>) {
  const lines = [page.summary && `## Role overview\n${page.summary}`, page.jd].filter(Boolean).join('\n\n').split('\n');
  const content = lines.map(line => {
    const heading = /^#{1,6}\s+(.+)/.exec(line);
    if (heading) return `<h2>${escape(heading[1])}</h2>`;
    if (!line.trim()) return '';
    const runs = parseInline(line.replace(/^\s*[-*•]\s+/, '• ')).map(run => {
      const text = escape(run.text);
      return run.bold ? `<strong>${text}</strong>` : run.italic ? `<em>${text}</em>` : text;
    });
    return `<p>${runs.join('')}</p>`;
  }).join('\n');
  return renderPdf(`<!doctype html><html lang="en"><head><meta charset="utf-8">
    <title>${escape(page.role || 'Job description')}</title><style>
    @page { size: A4; margin: 16mm 16mm 20mm; }
    body { margin: 0; font: 11pt/1.55 sans-serif; color: #17242e; overflow-wrap: anywhere; }
    header { background: #e8f5f8; padding: 14pt; } h1 { margin: 0; font-size: 20pt; }
    h2 { color: #087f9c; font-size: 14pt; margin: 16pt 0 4pt; break-after: avoid; }
    p { margin: 4pt 0; white-space: pre-wrap; widows: 2; orphans: 2; }
    </style></head><body><header><h1>${escape(page.role || 'Job description')}</h1>
    ${escape([page.location, page.department].filter(Boolean).join(' · '))}</header>${content}</body></html>`, 'Job description');
}
