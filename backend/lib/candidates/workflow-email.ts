import { fillTemplate, type OutreachSettings, type PlaceholderValues } from './outreach-settings';
import { escapeReviewText as esc } from './review-page';

export type EmailSettings = Pick<OutreachSettings, 'templates' | 'companyName'>;
export type EmailAction = { url: string; label: string };
export function textHtml(text: string) {
  return text.split(/\r?\n\s*\r?\n/).map(p => `<p>${esc(p).replace(/\r?\n/g, '<br>')}</p>`).join('');
}

/** HR's edited wording for one send (owner 2026-12-09); the saved template is unchanged. */
export type EmailOverride = { subject?: string; body?: string };

export function workflowCopy(settings: EmailSettings, id: string, values: PlaceholderValues, override?: EmailOverride) {
  const saved = settings.templates.find(t => t.channel === 'email' && t.id === id);
  if (!saved) throw new Error(`Recruitment email template ${id} is missing.`);
  const t = { ...saved, subject: override?.subject ?? saved.subject, body: override?.body ?? saved.body };
  const data = { company: settings.companyName, ...values };
  const subject = fillTemplate(t.subject ?? '', data);
  const body = fillTemplate(t.body, data);
  const gaps = [...new Set([...subject.gaps, ...body.gaps])];
  if (gaps.length) throw new Error(`Complete the ${t.name} template details: ${gaps.join(', ')}.`);
  return { subject: subject.text.replace(/[\r\n]+/g, ' ').slice(0, 250), body: body.text, buttonLabel: t.buttonLabel };
}

export function validUrl(url: string) {
  try {
    const target = new URL(url);
    return ['https:', 'http:'].includes(target.protocol) || (['mailto:', 'tel:'].includes(target.protocol) && !!target.pathname.trim());
  } catch { return false; }
}

export function emailLayout(company: string, subject: string, html: string, actions: EmailAction[]) {
  const links = actions.filter((a, i) => validUrl(a.url) && actions.findIndex(other => other.url === a.url) === i);
  if (!links.length) throw new Error('A valid recruitment email destination is required.');
  const buttons = links.map(({ url, label }) => `<p style="margin:20px 0 8px"><a href="${esc(url)}" style="display:inline-block;background:#08758b;color:#fff;border-radius:6px;padding:11px 20px;font-weight:bold;text-decoration:none">${esc(label)}</a></p><p style="font-size:13px;overflow-wrap:anywhere">Or use this link: <a href="${esc(url)}">${esc(url)}</a></p>`).join('');
  return `<div style="max-width:620px;margin:auto;font:15px/1.55 Arial,sans-serif;color:#172b38"><p style="color:#38606c">${esc(company)} · Recruitment</p><h2 style="font-size:20px">${esc(subject)}</h2>${html}${buttons}</div>`;
}

// Existing event bodies contain server-rendered details and sometimes several personal action links.
export function workflowEmail(settings: EmailSettings, event: string, subject: string, detailsHtml: string,
  fallback: EmailAction, values: PlaceholderValues = {}, override?: EmailOverride) {
  const actions: EmailAction[] = [];
  const details = detailsHtml.replace(/<a\b[^>]*?\bhref="([^"]+)"[^>]*>([^<]*)<\/a>/gi, (tag, href: string, label: string) => {
    const url = href.replace(/&amp;/g, '&');
    if (!validUrl(url)) return tag;
    actions.push({ url, label: label.replace(/&amp;/g, '&') });
    return '';
  });
  if (!actions.length) actions.push(fallback);
  const marker = '{{event_details}}';
  const copy = workflowCopy(settings, `email_${event}`, { ...values, event_subject: subject, event_details: marker, action_link: actions[0].url }, override);
  if (copy.buttonLabel) actions[0] = { ...actions[0], label: copy.buttonLabel };
  const body = copy.body.split(marker).map(text => text.trim() ? textHtml(text) : '').join(details)
    + (event === 'loi' && !copy.body.includes(marker) ? details : '');
  return { subject: copy.subject, html: emailLayout(settings.companyName, copy.subject, body, actions) };
}
