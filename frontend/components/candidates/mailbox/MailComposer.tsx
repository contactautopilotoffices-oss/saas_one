'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Bold, CalendarClock, ChevronDown, FileText, Italic, Link2, List, ListOrdered, Maximize2, Minimize2, Minus, Paperclip, Smile, Trash2, Underline, Wand2, X } from 'lucide-react';
import { fillTemplate, type OutreachTemplate } from '@/backend/lib/candidates/outreach-settings';
import type { RecruitmentEmail } from '@/backend/lib/candidates/email';
import type { MailPerson } from '@/backend/lib/candidates/mailbox';
import { createClient } from '@/frontend/utils/supabase/client';
import { api, qs } from '../api';
import { Spinner } from '../ui';
import { IconButton, Menu } from './parts';

/*
 * Owner 2026-12-17: the new-email window, Gmail-like in our own look — docked bottom right so the inbox stays
 * readable, with minimise and full screen. Sends through the existing draft → send path (the same blacklist and
 * consent checks, on every To, Cc and Bcc address). Stage 2 adds Cc/Bcc, simple formatting, attachments and
 * schedule send; those need 20261217000001 and say so if it has not run.
 */

export interface ComposeStart {
  key: string;
  /** Reply to this incoming email: the recipient is its sender and cannot be changed. */
  replyTo?: RecruitmentEmail;
  to?: MailPerson[];
  subject?: string;
  body?: string;
  /** An existing saved draft being reopened, with its Cc, Bcc and formatting. */
  draftId?: string;
  cc?: MailPerson[];
  bcc?: MailPerson[];
  html?: string;
}
export interface SendBox { id: string; address: string }

const EMOJI = ['🙂', '😊', '👍', '🙏', '👏', '🎉', '✅', '📌', '📅', '⏰', '💼', '📎', '🤝', '👋', '💡', '❗'];
const ENDPOINT = '/api/candidates/email';
const isEmail = (v: string) => /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(v);
const nameOf = (raw: string) => (raw.match(/^\s*"?([^"<]*?)"?\s*</)?.[1] || raw).trim();
const addressOf = (raw: string) => (raw.match(/<([^>]+)>/)?.[1] || raw).trim().toLowerCase();
const PERSON_TONE: Record<MailPerson['kind'], string> = {
  team: 'bg-sky-100 text-sky-900 dark:bg-sky-500/15 dark:text-sky-200',
  candidate: 'bg-violet-100 text-violet-900 dark:bg-violet-500/15 dark:text-violet-200',
  contact: 'bg-amber-100 text-amber-900 dark:bg-amber-500/15 dark:text-amber-200',
};
const KIND_LABEL: Record<MailPerson['kind'], string> = { team: 'Team', candidate: 'Candidate', contact: 'Contact' };
const KEEP = new Set(['B', 'STRONG', 'I', 'EM', 'U', 'BR', 'P', 'DIV', 'SPAN', 'UL', 'OL', 'LI', 'A', 'BLOCKQUOTE']);
/** A saved draft's formatting, rebuilt from plain formatting tags only before it goes back into the editor. */
function safeFormatting(html: string): DocumentFragment {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const out = document.createDocumentFragment();
  const copy = (from: Node, to: Node) => from.childNodes.forEach(n => {
    if (n.nodeType === Node.TEXT_NODE) { to.appendChild(document.createTextNode(n.textContent ?? '')); return; }
    if (!(n instanceof Element)) return;
    if (!KEEP.has(n.tagName)) { copy(n, to); return; }
    const el = document.createElement(n.tagName.toLowerCase());
    const href = n.getAttribute('href') ?? '';
    if (n.tagName === 'A' && /^(https?:|mailto:)/i.test(href)) el.setAttribute('href', href);
    to.appendChild(el); copy(n, el);
  });
  copy(doc.body, out);
  return out;
}

/** The "To" line: chips, typing, and suggestions from the company, candidates and past contacts. */
function PeopleField({ orgId, label, people, onChange, locked, extra }: { orgId: string; label: string; people: MailPerson[]; onChange: (p: MailPerson[]) => void; locked: boolean; extra?: React.ReactNode }) {
  const [text, setText] = useState('');
  const [found, setFound] = useState<{ q: string; people: MailPerson[] }>({ q: '', people: [] });
  const [active, setActive] = useState(0);
  const [error, setError] = useState('');
  const q = text.trim();
  useEffect(() => {
    if (q.length < 2) return;
    const ctrl = new AbortController();
    const timer = setTimeout(() => {
      void api<{ people: MailPerson[] }>(`${ENDPOINT}${qs({ orgId, view: 'people', q })}`, { signal: ctrl.signal }).then(r => { if (r.ok) setFound({ q, people: r.data.people }); });
    }, 200);
    return () => { clearTimeout(timer); ctrl.abort(); };
  }, [orgId, q]);
  const suggestions = q.length >= 2 && found.q === q ? found.people.filter(p => !people.some(x => x.email === p.email)) : [];
  const add = (p: MailPerson) => { onChange([...people, p]); setText(''); setActive(0); setError(''); };
  const addTyped = () => {
    const v = q.replace(/[,;]$/, '').toLowerCase();
    if (!v) return true;
    if (people.some(p => p.email === v)) { setText(''); return true; }
    if (!isEmail(v)) { setError(`"${v}" is not an email address.`); return false; }
    add({ name: v, email: v, kind: 'contact', detail: '' });
    return true;
  };
  const fieldId = `compose-${label.toLowerCase()}`, listId = `${fieldId}-suggestions`;
  return <div className="relative">
    <div className="flex min-h-11 flex-wrap items-center gap-1.5 border-b border-border-subtle px-4 py-1.5">
      <label htmlFor={fieldId} className="w-14 shrink-0 text-sm text-text-secondary">{label}</label>
      {people.map(p => <span key={p.email} title={p.email} className="inline-flex h-7 max-w-full items-center gap-1 rounded-full bg-primary/10 pl-2.5 pr-1 text-sm font-semibold text-primary-dark dark:text-primary">
        <span className="truncate">{p.name || p.email}</span>
        {!locked && <button type="button" aria-label={`Remove ${p.name || p.email}`} onClick={() => onChange(people.filter(x => x.email !== p.email))} className="inline-flex h-5 w-5 items-center justify-center rounded-full hover:bg-primary/15"><X className="h-3 w-3" aria-hidden /></button>}
      </span>)}
      {!locked && <input id={fieldId} value={text} autoComplete="off" role="combobox" aria-expanded={suggestions.length > 0} aria-controls={listId} aria-autocomplete="list"
        aria-activedescendant={suggestions.length ? `${listId}-${active}` : undefined} placeholder={people.length ? '' : 'Name or email'}
        className="h-8 min-w-36 flex-1 bg-transparent text-[15px] text-text-primary outline-none placeholder:text-text-tertiary"
        onChange={e => { setText(e.target.value); setError(''); setActive(0); }}
        onBlur={() => { if (isEmail(q)) addTyped(); }}
        onKeyDown={e => {
          if (e.key === 'ArrowDown' && suggestions.length) { e.preventDefault(); setActive(a => (a + 1) % suggestions.length); }
          else if (e.key === 'ArrowUp' && suggestions.length) { e.preventDefault(); setActive(a => (a - 1 + suggestions.length) % suggestions.length); }
          else if ((e.key === 'Enter' || e.key === ',' || e.key === ';' || e.key === 'Tab') && q) {
            if (e.key === 'Tab' && !suggestions.length && !isEmail(q)) return;
            e.preventDefault();
            if (suggestions.length && !isEmail(q)) add(suggestions[Math.min(active, suggestions.length - 1)]); else addTyped();
          } else if (e.key === 'Backspace' && !text && people.length) onChange(people.slice(0, -1));
        }} />}
      {extra}
    </div>
    {error && <p role="alert" className="px-4 py-1.5 text-sm font-semibold text-red-700 dark:text-red-300">{error}</p>}
    {suggestions.length > 0 && <ul id={listId} role="listbox" aria-label="People" className="absolute left-16 top-full z-30 mt-1 w-[min(26rem,calc(100%-5rem))] overflow-hidden rounded-xl bg-surface p-1 shadow-[var(--w-shadow-drag)] ring-1 ring-border">
      {suggestions.map((p, i) => <li key={p.email} id={`${listId}-${i}`} role="option" aria-selected={i === active}
        onMouseDown={e => { e.preventDefault(); add(p); }} onMouseEnter={() => setActive(i)}
        className={`flex cursor-pointer items-center gap-3 rounded-lg px-2.5 py-2 ${i === active ? 'bg-surface-elevated' : ''}`}>
        <span className="min-w-0 flex-1"><span className="block truncate text-sm font-semibold text-text-primary">{p.name}</span><span className="block truncate text-xs text-text-secondary">{p.detail ? `${p.detail} · ` : ''}{p.email}</span></span>
        <span className={`shrink-0 rounded-md px-1.5 py-0.5 text-[11px] font-bold ${PERSON_TONE[p.kind]}`}>{KIND_LABEL[p.kind]}</span>
      </li>)}
    </ul>}
  </div>;
}

export default function MailComposer({ orgId, start, boxes, boxId, company, onClose, onSent, onSaved }: {
  orgId: string; start: ComposeStart; boxes: SendBox[]; boxId: string; company?: string;
  onClose: () => void; onSent: (message: RecruitmentEmail) => void; onSaved: (note: string) => void;
}) {
  const reply = start.replyTo;
  const [mode, setMode] = useState<'dock' | 'min' | 'full'>('dock');
  const [from, setFrom] = useState(reply?.connection_id ?? boxId);
  const [to, setTo] = useState<MailPerson[]>(() => reply ? [{ name: nameOf(reply.sender), email: addressOf(reply.sender), kind: reply.candidate_id ? 'candidate' : 'contact', detail: '' }] : start.to ?? []);
  const [subject, setSubject] = useState(start.subject ?? (reply ? `Re: ${reply.subject.replace(/^re:\s*/i, '')}`.slice(0, 250) : ''));
  const [body, setBody] = useState(start.body ?? '');
  const [cc, setCc] = useState<MailPerson[]>(start.cc ?? []);
  const [bcc, setBcc] = useState<MailPerson[]>(start.bcc ?? []);
  const [copies, setCopies] = useState(Boolean(start.cc?.length || start.bcc?.length));
  const [files, setFiles] = useState<{ id: string; name: string; size: number }[]>([]);
  const [uploading, setUploading] = useState(0);
  const [picking, setPicking] = useState(false);
  const [when, setWhen] = useState('');
  const picker = useRef<HTMLInputElement>(null);
  const [draftId] = useState(start.draftId ?? (() => crypto.randomUUID()));
  const [busy, setBusy] = useState<'' | 'send' | 'save' | 'ai'>('');
  const [error, setError] = useState('');
  const [templates, setTemplates] = useState<OutreachTemplate[]>([]);
  const text = useRef<HTMLDivElement>(null);
  // The editor is uncontrolled (formatting lives in its HTML); `body` mirrors its plain text for checks and the list.
  const setEditor = (value: string) => { if (text.current) text.current.innerText = value; setBody(value); };
  useEffect(() => {
    const el = text.current;
    if (!el) return;
    if (start.html) { el.replaceChildren(safeFormatting(start.html)); setBody(el.innerText); }
    else if (start.body) el.innerText = start.body;
  }, [start.body, start.html]);
  useEffect(() => {
    if (!start.draftId) return;
    const ctrl = new AbortController();
    void api<{ files: { id: string; name: string; size: number }[] }>(`${ENDPOINT}${qs({ orgId, view: 'draft-files', id: start.draftId })}`, { signal: ctrl.signal })
      .then(r => { if (r.ok) setFiles(r.data.files); });
    return () => ctrl.abort();
  }, [orgId, start.draftId]);
  useEffect(() => {
    const ctrl = new AbortController();
    void api<{ settings: { templates: OutreachTemplate[] } }>(`/api/candidates/outreach/settings${qs({ orgId })}`, { signal: ctrl.signal })
      .then(r => { if (r.ok) setTemplates(r.data.settings.templates.filter(t => t.channel === 'email' && t.body.trim())); });
    return () => ctrl.abort();
  }, [orgId]);
  useEffect(() => { if (reply || start.body) text.current?.focus(); }, [reply, start.body]);
  const firstName = useMemo(() => (to[0]?.name || '').split(/[\s@.]/)[0], [to]);
  const dirty = Boolean(body.trim() || subject.trim() !== (start.subject ?? subject).trim() || (!reply && to.length));

  const format = (command: string, value?: string) => {
    text.current?.focus();
    // execCommand is old but is still the one way every browser formats a contenteditable without a library.
    document.execCommand(command, false, value);
    setBody(text.current?.innerText ?? '');
  };
  const insert = (value: string) => format('insertText', value);
  const addLink = () => {
    const url = window.prompt('Link address (https://…)');
    if (url && /^https?:\/\/\S+$/i.test(url.trim())) format('createLink', url.trim());
    else if (url) setError('Links must start with http:// or https://.');
  };
  const payload = () => ({ id: draftId, connectionId: from, subject: subject.trim(), body: (text.current?.innerText ?? body).trim(),
    ...(reply ? { replyToId: reply.id } : { to: to.map(p => p.email) }),
    ...(cc.length ? { cc: cc.map(p => p.email) } : {}), ...(bcc.length ? { bcc: bcc.map(p => p.email) } : {}),
    html: text.current?.innerHTML ?? '' });
  // Files go straight to private storage through a one-time signed upload, so large files are not limited by the server.
  const attach = async (list: FileList | null) => {
    if (!list?.length) return;
    setError('');
    for (const file of Array.from(list)) {
      if (file.size > 25 * 1024 * 1024) { setError(`${file.name} is over 25 MB.`); continue; }
      setUploading(n => n + 1);
      try {
        const slot = await api<{ path: string; token: string }>(ENDPOINT, { json: { orgId, action: 'file-upload', draftId, connectionId: from, size: file.size } });
        if (!slot.ok) { setError(slot.error); break; }
        const up = await createClient().storage.from('recruitment-mail').uploadToSignedUrl(slot.data.path, slot.data.token, file, { contentType: file.type || 'application/octet-stream' });
        if (up.error) { setError(`${file.name} could not be uploaded. Try again.`); break; }
        const added = await api<{ file: { id: string; name: string; size: number } }>(ENDPOINT, { json: { orgId, action: 'file-added', draftId, connectionId: from, path: slot.data.path, name: file.name, type: file.type } });
        if (!added.ok) { setError(added.error); break; }
        setFiles(f => [...f, added.data.file]);
      } finally { setUploading(n => n - 1); }
    }
    if (picker.current) picker.current.value = '';
  };
  const discard = async () => {
    setBusy('save');
    const r = await api(ENDPOINT, { json: { orgId, action: 'discard', draftId } });
    setBusy('');
    if (!r.ok) { setError(r.error); return; }
    onSaved(start.draftId ? 'Draft deleted' : 'Discarded'); onClose();
  };
  const unattach = async (id: string) => {
    const r = await api(ENDPOINT, { json: { orgId, action: 'remove-file', draftId, fileId: id } });
    if (r.ok) setFiles(f => f.filter(x => x.id !== id)); else setError(r.error);
  };
  const check = () => {
    if (!reply && !to.length) return 'Add at least one person in To.';
    if (!subject.trim()) return 'Add a subject.';
    if (!(text.current?.innerText ?? body).trim()) return 'Write a message first.';
    if (!from) return 'Choose a mailbox to send from.';
    if (uploading) return 'Wait for the files to finish attaching.';
    return '';
  };
  const save = async () => {
    const problem = check(); if (problem) return problem;
    const r = await api<{ message: RecruitmentEmail }>(ENDPOINT, { json: { orgId, action: 'draft', ...payload() } });
    return r.ok ? r.data.message : r.error;
  };
  const send = async () => {
    setBusy('send'); setError('');
    const saved = await save();
    if (typeof saved === 'string') { setBusy(''); setError(saved); if (mode === 'min') setMode('dock'); return; }
    // The window is the review: what is on screen is what is sent, so the saved draft is sent straight away.
    const r = await api<{ message: RecruitmentEmail }>(ENDPOINT, { json: { orgId, action: 'send', id: saved.id, reviewedAt: saved.updated_at } });
    setBusy('');
    if (!r.ok) { setError(r.error); return; }
    if (r.data.message.status !== 'sent') { setError(r.data.message.last_error || 'Sending was not confirmed. It is in Sent with its status.'); onSent(r.data.message); return; }
    onSent(r.data.message);
  };
  const schedule = async (at: Date) => {
    setBusy('send'); setError(''); setPicking(false);
    const saved = await save();
    if (typeof saved === 'string') { setBusy(''); setError(saved); return; }
    const r = await api<{ message: RecruitmentEmail }>(ENDPOINT, { json: { orgId, action: 'schedule', id: saved.id, sendAt: at.toISOString() } });
    setBusy('');
    if (!r.ok) { setError(r.error); return; }
    onSaved(`Scheduled for ${at.toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}`); onClose();
  };
  const at = (days: number, hour: number) => { const d = new Date(); d.setDate(d.getDate() + days); d.setHours(hour, 0, 0, 0); return d; };
  const monday = () => at(((8 - new Date().getDay()) % 7) || 7, 9);
  const close = async () => {
    if (!dirty || check()) { onClose(); if (dirty) onSaved('Draft not saved: it needs a recipient, subject and message.'); return; }
    setBusy('save');
    const saved = await save();
    setBusy('');
    if (typeof saved === 'string') { setError(saved); return; }
    onSaved('Draft saved to Drafts'); onClose();
  };
  const helpWrite = async () => {
    if (!reply) return;
    setBusy('ai'); setError('');
    const r = await api<{ body: string }>(ENDPOINT, { json: { orgId, action: 'reply-draft', id: reply.id } });
    setBusy('');
    if (r.ok) setEditor(r.data.body); else setError(r.error);
  };
  const title = subject.trim() || (reply ? 'Reply' : 'New email');
  const frame = mode === 'full'
    ? 'left-1/2 top-1/2 h-[calc(100dvh-4rem)] w-[min(64rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 rounded-2xl'
    : `bottom-0 right-6 w-[min(38rem,calc(100vw-2rem))] rounded-t-2xl ${mode === 'min' ? 'h-auto' : 'h-[min(40rem,calc(100dvh-5rem))]'}`;

  return <>
    {mode === 'full' && <div aria-hidden className="fixed inset-0 z-40 bg-black/40" onClick={() => setMode('dock')} />}
    <section role="dialog" aria-label={title} aria-modal={mode === 'full'} className={`fixed z-50 flex flex-col overflow-hidden bg-surface shadow-[0_24px_60px_-16px_rgba(16,24,40,.35)] ring-1 ring-border ${frame}`}
      onKeyDown={e => { if (e.key === 'Escape' && mode === 'full') { e.stopPropagation(); setMode('dock'); } }}>
      <header className="flex items-center gap-1 bg-primary/10 py-1.5 pl-4 pr-2">
        <button type="button" className="min-w-0 flex-1 truncate py-1.5 text-left text-[15px] font-extrabold text-text-primary" onClick={() => setMode(m => m === 'min' ? 'dock' : 'min')}>{title}</button>
        {busy === 'save' && <span className="text-xs text-text-secondary">Saving…</span>}
        <IconButton label={mode === 'min' ? 'Restore' : 'Minimise'} tipBelow onClick={() => setMode(m => m === 'min' ? 'dock' : 'min')}><Minus /></IconButton>
        <IconButton label={mode === 'full' ? 'Exit full screen' : 'Full screen'} tipBelow onClick={() => setMode(m => m === 'full' ? 'dock' : 'full')}>{mode === 'full' ? <Minimize2 /> : <Maximize2 />}</IconButton>
        <IconButton label="Save and close" tipBelow disabled={Boolean(busy)} onClick={() => void close()}><X /></IconButton>
      </header>

      <div className={mode === 'min' ? 'hidden' : 'flex min-h-0 flex-1 flex-col'}>
        <label className="flex min-h-11 items-center gap-2 border-b border-border-subtle px-4">
          <span className="w-14 shrink-0 text-sm text-text-secondary">From</span>
          <select value={from} disabled={Boolean(reply) || Boolean(busy)} onChange={e => setFrom(e.target.value)} className="h-9 min-w-0 flex-1 bg-transparent text-sm font-semibold text-text-primary outline-none disabled:opacity-100">
            {boxes.map(b => <option key={b.id} value={b.id}>{company ? `${company} <${b.address}>` : b.address}</option>)}
          </select>
        </label>
        <PeopleField orgId={orgId} label="To" people={to} onChange={setTo} locked={Boolean(reply)}
          extra={!copies && <button type="button" onClick={() => setCopies(true)} className="ml-auto shrink-0 rounded-md px-1.5 py-1 text-sm font-semibold text-text-secondary hover:bg-surface-elevated hover:text-text-primary">Cc Bcc</button>} />
        {copies && <>
          <PeopleField orgId={orgId} label="Cc" people={cc} onChange={setCc} locked={false} />
          <PeopleField orgId={orgId} label="Bcc" people={bcc} onChange={setBcc} locked={false} />
        </>}
        <label className="flex min-h-11 items-center border-b border-border-subtle px-4">
          <span className="sr-only">Subject</span>
          <input value={subject} maxLength={250} placeholder="Subject" onChange={e => setSubject(e.target.value.replace(/[\r\n]/g, ' '))} className="h-9 w-full bg-transparent text-[15px] font-semibold text-text-primary outline-none placeholder:font-normal placeholder:text-text-tertiary" />
        </label>
        {error && <p role="alert" className="bg-red-50 px-4 py-2 text-sm font-semibold text-red-800 dark:bg-red-500/10 dark:text-red-200">{error}</p>}
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-4 py-3">
          <div ref={text} contentEditable suppressContentEditableWarning role="textbox" aria-multiline aria-label="Message" data-placeholder="Write your email…"
            onInput={e => setBody(e.currentTarget.innerText.slice(0, 20_000))}
            onKeyDown={e => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); if (!busy) void send(); } }}
            className="min-h-40 w-full flex-1 bg-transparent text-[15px] leading-7 text-text-primary outline-none empty:before:text-text-tertiary empty:before:content-[attr(data-placeholder)] [&_a]:text-primary [&_a]:underline [&_ol]:list-decimal [&_ol]:pl-6 [&_ul]:list-disc [&_ul]:pl-6" />
          {(files.length > 0 || uploading > 0) && <ul aria-label="Attached files" className="mt-3 flex flex-wrap gap-2">
            {files.map(f => <li key={f.id} className="inline-flex h-8 max-w-full items-center gap-1.5 rounded-lg bg-surface-elevated pl-2.5 pr-1 text-sm ring-1 ring-border-subtle">
              <Paperclip className="h-3.5 w-3.5 shrink-0 text-text-secondary" aria-hidden />
              <span className="truncate font-semibold text-text-primary">{f.name}</span>
              <span className="shrink-0 text-xs text-text-secondary">{f.size < 1048576 ? `${Math.max(1, Math.round(f.size / 1024))} KB` : `${(f.size / 1048576).toFixed(1)} MB`}</span>
              <button type="button" aria-label={`Remove ${f.name}`} onClick={() => void unattach(f.id)} className="inline-flex h-6 w-6 items-center justify-center rounded-md hover:bg-border-subtle"><X className="h-3.5 w-3.5" aria-hidden /></button>
            </li>)}
            {uploading > 0 && <li className="inline-flex h-8 items-center gap-2 px-2 text-sm text-text-secondary"><Spinner className="h-3.5 w-3.5" />Attaching…</li>}
          </ul>}
          {reply && <details className="mt-3 text-sm text-text-secondary"><summary className="cursor-pointer text-xs font-semibold">Show the email you are replying to</summary>
            <blockquote className="mt-2 whitespace-pre-wrap border-l-2 border-border pl-3">{reply.body.slice(0, 4000)}</blockquote></details>}
        </div>

        <div role="toolbar" aria-label="Formatting" className="flex flex-wrap items-center gap-0.5 border-t border-border-subtle px-3 py-1">
          <IconButton label="Bold" onClick={() => format('bold')}><Bold /></IconButton>
          <IconButton label="Italic" onClick={() => format('italic')}><Italic /></IconButton>
          <IconButton label="Underline" onClick={() => format('underline')}><Underline /></IconButton>
          <IconButton label="Bulleted list" onClick={() => format('insertUnorderedList')}><List /></IconButton>
          <IconButton label="Numbered list" onClick={() => format('insertOrderedList')}><ListOrdered /></IconButton>
          <IconButton label="Add link" onClick={addLink}><Link2 /></IconButton>
        </div>
        {picking && <div className="flex flex-wrap items-center gap-2 border-t border-border-subtle bg-surface-elevated px-4 py-2.5">
          <label htmlFor="compose-when" className="text-sm font-semibold text-text-primary">Send on</label>
          <input id="compose-when" type="datetime-local" value={when} onChange={e => setWhen(e.target.value)} className="h-9 rounded-lg bg-surface px-2 text-sm text-text-primary ring-1 ring-border" />
          <button type="button" disabled={!when || Boolean(busy)} onClick={() => void schedule(new Date(when))} className="h-9 rounded-lg bg-primary px-3 text-sm font-bold text-white disabled:opacity-50">Schedule</button>
          <button type="button" onClick={() => setPicking(false)} className="h-9 rounded-lg px-3 text-sm font-semibold text-text-secondary hover:text-text-primary">Cancel</button>
        </div>}
        <footer className="flex flex-wrap items-center gap-0.5 border-t border-border-subtle px-3 py-2.5">
          <div className="mr-2 flex">
            <button type="button" disabled={Boolean(busy)} onClick={() => void send()} className="inline-flex h-10 items-center gap-2 rounded-l-full bg-primary pl-5 pr-4 text-[15px] font-extrabold text-white hover:bg-primary-dark disabled:opacity-60">
              {busy === 'send' && <Spinner className="h-4 w-4" />}Send
            </button>
            <Menu label="Schedule send" icon={<ChevronDown />} disabled={Boolean(busy)} up align="left"
              className="!h-10 !w-9 !rounded-l-none !rounded-r-full border-l border-white/30 !bg-primary !text-white hover:!bg-primary-dark"
              items={[
                { label: 'Tomorrow morning', hint: at(1, 9).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' }), onSelect: () => void schedule(at(1, 9)) },
                { label: 'Tomorrow afternoon', hint: at(1, 14).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' }), onSelect: () => void schedule(at(1, 14)) },
                { label: 'Monday morning', hint: monday().toLocaleString([], { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }), onSelect: () => void schedule(monday()) },
                { label: 'Pick date and time…', onSelect: () => setPicking(true) },
              ]} />
          </div>
          {reply && <IconButton label="Help me write" disabled={Boolean(busy)} onClick={() => void helpWrite()} className="text-violet-700 dark:text-violet-300">{busy === 'ai' ? <Spinner className="h-4 w-4" /> : <Wand2 />}</IconButton>}
          <Menu label="Templates" icon={<FileText />} disabled={!templates.length} items={templates.map(t => ({ label: t.name, hint: t.subject || '', onSelect: () => {
            const values = { candidate_name: to[0]?.name, full_name: to[0]?.name, first_name: firstName, company };
            if (!subject.trim() && t.subject) setSubject(fillTemplate(t.subject, values).text.slice(0, 250));
            setEditor(fillTemplate(t.body, values).text);
          } }))} />
          <Menu label="Insert emoji" icon={<Smile />} grid items={EMOJI.map(e => ({ label: e, onSelect: () => insert(e) }))} />
          <input ref={picker} type="file" multiple hidden onChange={e => void attach(e.target.files)} />
          <IconButton label="Attach files (up to 25 MB)" disabled={Boolean(busy)} onClick={() => picker.current?.click()}><Paperclip /></IconButton>
          <IconButton label="Schedule send" disabled={Boolean(busy)} onClick={() => setPicking(p => !p)}><CalendarClock /></IconButton>
          <span className="flex-1" />
          <IconButton label="Discard draft" disabled={Boolean(busy)} onClick={() => void discard()}><Trash2 /></IconButton>
        </footer>
      </div>
    </section>
  </>;
}
