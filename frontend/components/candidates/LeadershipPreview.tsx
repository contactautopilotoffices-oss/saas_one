import { useState, useRef } from 'react';
import { ChevronDown, ChevronUp, Search, X, ArrowUpRight, Pencil, GripVertical } from 'lucide-react';
import type { Audience, leadershipCopy } from '@/backend/lib/candidates/leadership-copy';
import {
  defaultEmail,
  defaultWhatsApp,
  validWhatsApp,
  whatsappParams,
  whatsappLimit,
  emailSchema,
  fields,
  renderEmail,
  whatsappPreview,
} from '@/backend/lib/candidates/leadership-template';
import { api } from './api';
import { INPUT, BTN_SECONDARY } from './ui';

export type LeadershipPreviewData = {
  people: Audience[];
  directory: Audience[];
  department: string;
  title: string;
  email: typeof defaultEmail;
  whatsapp: string;
  canConfigure: boolean;
};

export function LeadershipPreview({
  orgId,
  audience,
  onChange,
  enabled,
  onToggle,
  error,
  copy,
}: {
  orgId: string;
  audience: LeadershipPreviewData | null;
  onChange: (value: LeadershipPreviewData) => void;
  enabled: boolean;
  onToggle: (value: boolean) => void;
  error: string;
  copy: ReturnType<typeof leadershipCopy>;
}) {
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [channel, setChannel] = useState('Email');
  const [query, search] = useState('');
  const [show, setShow] = useState(false);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState('');
  const people = audience?.people ?? [];
  const email = audience?.email ?? defaultEmail;
  const message = renderEmail(copy, email);
  const matches =
    audience?.directory.filter((p) =>
      [p.name, p.department, p.designation].join(' ').toLowerCase().includes(query.trim().toLowerCase()),
    ) ?? [];
  const via = people.filter((p) => (channel === 'Email' ? p.email : channel === 'WhatsApp' ? p.whatsapp : true));
  const invalid = !emailSchema.safeParse(email).success;
  const isWA = channel === 'WhatsApp';
  const whatsapp = audience?.whatsapp ?? defaultWhatsApp;
  const waError = !validWhatsApp(copy, whatsapp);
  const body = useRef<HTMLTextAreaElement>(null);
  const target = useRef<HTMLTextAreaElement | HTMLInputElement | null>(null);
  function focus(e: React.FocusEvent<HTMLTextAreaElement | HTMLInputElement>) {
    target.current = e.currentTarget;
  }
  function change(patch: Partial<typeof email>) {
    if (audience)
      onChange(
        isWA ? { ...audience, whatsapp: patch.body ?? whatsapp } : { ...audience, email: { ...email, ...patch } },
      );
    setStatus('');
  }
  function insert(token: string) {
    if (!target.current?.isConnected) target.current = null;
    const input = target.current ?? body.current;
    if (!input) return;
    const start = target.current ? (input.selectionStart ?? 0) : input.value.length;
    const end = target.current ? (input.selectionEnd ?? start) : start;
    const value = input.value.slice(0, start) + token + input.value.slice(end);
    if (value.length > input.maxLength) {
      input.focus();
      return;
    }
    change({ [input.name]: value });
    input.focus();
    requestAnimationFrame(() => input.setSelectionRange(start + token.length, start + token.length));
  }
  async function save() {
    setSaving(true);
    const res = await api('/api/candidates/interviews', {
      method: 'PATCH',
      json: isWA ? { orgId, whatsapp } : { orgId, email },
    });
    setStatus(res.ok ? 'Default saved for future interviews across the organization.' : res.error);
    setSaving(false);
  }
  const Toggle = open ? ChevronUp : ChevronDown;
  return (
    <section
      aria-label="Leadership notifications"
      className="mt-4 rounded-2xl border border-border bg-surface p-3 text-sm text-text-primary sm:p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label className="flex items-start gap-2.5 font-semibold">
          <input
            className="mt-0.5 size-4 shrink-0 accent-teal-700"
            type="checkbox"
            checked={enabled}
            onChange={(e) => onToggle(e.target.checked)}
          />
          Notify department leadership for this round
        </label>
        {enabled && audience && (
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
            className="flex items-center gap-1 text-xs font-semibold text-text-secondary"
          >
            {open ? 'Hide preview' : 'Show preview'}
            <Toggle size={16} />
          </button>
        )}
      </div>
      {enabled &&
        (!audience ? (
          <p className="mt-2" role="status">
            {error || 'Checking recipients…'}
          </p>
        ) : (
          <>
            <div className="mt-3 flex flex-wrap !gap-2">
              {people.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  aria-label={'Remove recipient ' + p.name}
                  className="inline-flex !min-h-8 items-center gap-1.5 rounded-full bg-teal-600/10 px-3 py-1.5 text-xs font-semibold hover:ring-1 hover:ring-error"
                  onClick={() => onChange({ ...audience, people: people.filter((other) => other.id !== p.id) })}
                >
                  {p.name}
                  <X size={13} />
                </button>
              ))}
            </div>
            <div
              className="mt-2"
              onBlur={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget)) setShow(false);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Escape') setShow(false);
              }}
            >
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-text-secondary" />
                <input
                  type="search"
                  aria-label="Search notification recipients"
                  className={INPUT + ' !pl-9'}
                  placeholder="Name or department"
                  value={query}
                  onFocus={() => setShow(true)}
                  onClick={() => setShow(true)}
                  onChange={(e) => {
                    search(e.target.value);
                    setShow(true);
                  }}
                />
              </div>
              {show && (
                <div className="mt-1 max-h-44 overflow-y-auto rounded-xl border border-border">
                  {matches.map((p) => {
                    const selected = people.some((other) => other.id === p.id);
                    return (
                      <button
                        type="button"
                        key={p.id}
                        aria-pressed={selected}
                        disabled={!selected && people.length >= 100}
                        className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left hover:bg-teal-600/10"
                        onClick={() => {
                          onChange({
                            ...audience,
                            people: selected ? people.filter((other) => other.id !== p.id) : [...people, p],
                          });
                          search('');
                          setShow(false);
                        }}
                      >
                        <span>
                          {p.name}
                          <span className="block text-xs text-text-secondary">
                            {[p.designation, p.department].filter(Boolean).join(' · ')}
                          </span>
                        </span>
                        <span className="text-xs font-semibold">{selected ? 'Remove' : 'Add'}</span>
                      </button>
                    );
                  })}
                  {!matches.length && <p className="p-3">No matching recipients.</p>}
                </div>
              )}
            </div>
            <p className="mt-2 text-xs text-text-secondary">
              {people.length
                ? 'Recipients can view the CV, job description and report for this round.'
                : 'No recipients selected. No leadership notifications will be sent.'}
            </p>
            {open && (
              <>
                <div className="mt-3 flex gap-5 border-b border-border">
                  {['Email', 'WhatsApp', 'In-app'].map((c) => (
                    <button
                      type="button"
                      key={c}
                      aria-pressed={channel === c}
                      disabled={saving}
                      onClick={() => {
                        if (c !== channel) {
                          setChannel(c);
                          setEditing(false);
                          setStatus('');
                          target.current = null;
                        }
                      }}
                      className={
                        'border-b-2 py-2.5 font-semibold ' +
                        (channel === c
                          ? 'border-teal-600 text-teal-700 dark:text-teal-300'
                          : 'border-transparent text-text-secondary')
                      }
                    >
                      {c}
                    </button>
                  ))}
                </div>
                <div className="mt-4 break-words">
                  <p className="mb-3 text-xs text-text-secondary">
                    {via.length ? 'To: ' + via.map((p) => p.name).join(', ') : 'No recipients for this channel.'}
                  </p>
                  {channel !== 'In-app' && (
                    <>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <h4 className="text-base font-semibold">{isWA ? 'WhatsApp message' : message.title}</h4>
                        <button
                          type="button"
                          className="inline-flex items-center gap-1.5 text-xs font-semibold"
                          aria-expanded={editing}
                          onClick={() => {
                            setEditing(!editing);
                            target.current = null;
                          }}
                        >
                          <Pencil size={14} />
                          {editing ? 'Done editing' : isWA ? 'Edit WhatsApp' : 'Edit email'}
                        </button>
                      </div>
                      {editing && (
                        <fieldset
                          disabled={saving}
                          className="my-3 min-w-0 space-y-3 rounded-xl border border-border bg-teal-700/[.03] p-3 text-xs sm:p-4"
                        >
                          <div>
                            <p className="font-semibold">Insert a field</p>
                            <p className="mt-1 text-text-secondary">
                              Drag into the text or tap to insert at the cursor.
                            </p>
                            <div className="mt-2 flex flex-wrap !gap-1.5">
                              {Object.entries(fields).map(([key, label]) => {
                                if (isWA && key === 'interview_link') return null;
                                const token = '{{' + key + '}}';
                                return (
                                  <button
                                    type="button"
                                    key={key}
                                    draggable
                                    className="inline-flex !min-h-8 cursor-grab items-center gap-1 rounded-lg border border-border bg-surface px-2 py-1 font-medium hover:border-teal-600 hover:text-teal-700 active:cursor-grabbing"
                                    onDragStart={(e) => {
                                      e.dataTransfer.effectAllowed = 'copy';
                                      e.dataTransfer.setData('text/plain', token);
                                    }}
                                    onClick={() => insert(token)}
                                  >
                                    <GripVertical size={13} className="text-teal-600" aria-hidden />
                                    {label}
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                          {!isWA && (
                            <label className="block font-medium">
                              Subject
                              <input
                                name="subject"
                                onFocus={focus}
                                className={INPUT + ' mt-1'}
                                value={email.subject}
                                maxLength={200}
                                onChange={(e) => change({ subject: e.target.value })}
                              />
                            </label>
                          )}
                          <label className="block font-medium">
                            {isWA ? 'Recruiter note' : 'Message'}
                            <textarea
                              ref={body}
                              name="body"
                              onFocus={focus}
                              rows={isWA ? 3 : 4}
                              className={INPUT + ' mt-1 font-normal'}
                              value={isWA ? whatsapp : email.body}
                              maxLength={isWA ? whatsappLimit : 3000}
                              onChange={(e) => change({ body: e.target.value })}
                            />
                          </label>
                          {isWA ? (
                            <p className="leading-5 text-text-secondary">
                              The interview details and button are included automatically. Your note appears on one line.
                            </p>
                          ) : (
                            <label className="block font-medium">
                              Button label
                              <input
                                name="buttonLabel"
                                onFocus={focus}
                                className={INPUT + ' mt-1'}
                                value={email.buttonLabel}
                                maxLength={80}
                                onChange={(e) => change({ buttonLabel: e.target.value })}
                              />
                            </label>
                          )}
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <button
                              type="button"
                              onClick={() => change(isWA ? { body: defaultWhatsApp } : defaultEmail)}
                            >
                              Restore original
                            </button>
                            {audience.canConfigure && (
                              <button
                                type="button"
                                className={BTN_SECONDARY}
                                disabled={(isWA ? waError : invalid) || saving}
                                onClick={save}
                              >
                                {saving ? 'Saving…' : 'Save as default template'}
                              </button>
                            )}
                          </div>
                          {audience.canConfigure && (
                            <p role="status" className="text-text-secondary">
                              {status || 'Saving replaces the ' + channel + ' default across the organization.'}
                            </p>
                          )}
                        </fieldset>
                      )}
                      {editing && (
                        <p className="my-3 text-xs font-semibold uppercase tracking-wider text-text-secondary">
                          Live preview
                        </p>
                      )}
                    </>
                  )}
                  {channel === 'Email' ? (
                    <>
                      {editing && <h4 className="text-base font-semibold">{message.title}</h4>}
                      <p className="mt-2 whitespace-pre-wrap leading-6">{message.body}</p>
                      <dl className="my-4 grid gap-x-6 gap-y-2 border-y border-border py-4 sm:grid-flow-col sm:grid-cols-2 sm:grid-rows-3">
                        {message.rows.map(([label, value]) => (
                          <div key={label} className="grid grid-cols-[6rem_minmax(0,1fr)] gap-2">
                            <dt className="text-text-secondary">{label}</dt>
                            <dd className="font-medium">{value}</dd>
                          </div>
                        ))}
                      </dl>
                      <span className="inline-flex items-center gap-1 font-semibold text-teal-700 dark:text-teal-300">
                        {message.link}
                        <ArrowUpRight size={16} />
                      </span>
                      <p className="mt-1 text-xs text-text-secondary">
                        Sign in to view the full details, CV and job description.
                      </p>
                    </>
                  ) : channel === 'WhatsApp' ? (
                    (via.length ? via : [{ id: 'example', name: 'Recipient' }]).map((p) => {
                      const params = whatsappParams(copy, p.name, whatsapp);
                      return (
                        <p key={p.id} className="mb-2 whitespace-pre-wrap rounded-xl bg-teal-600/5 p-3">
                          {whatsappPreview(params).split(/(\*[^*\n]+:\*)/g).map((part, i) =>
                            i % 2 ? <strong key={i}>{part.slice(1, -1)}</strong> : part
                          )}
                          <span className="mt-3 flex items-center justify-center gap-1 border-t border-border pt-3 font-semibold text-teal-700 dark:text-teal-300">
                            View Interview Details <ArrowUpRight size={16} />
                          </span>
                        </p>
                      );
                    })
                  ) : (
                    <>
                      <strong>{copy.title}</strong>
                      <p className="mt-2">{copy.details.slice(0, 500)}</p>
                    </>
                  )}
                </div>
                <p className="mt-4 border-t border-border pt-3 text-xs leading-5 text-text-secondary">
                  Scheduling creates a secure link. Recipients get updates if the interview changes or is cancelled,
                  then a report once AI analysis and all scorecards are ready.
                </p>
              </>
            )}
            {waError && (
              <p role="alert" className="mt-2 text-error">
                Check the note fields and length. The complete WhatsApp message must fit within 1,024 characters.
              </p>
            )}
            {invalid && (
              <p role="alert" className="mt-2 text-error">
                Check the email subject, message, button label and placeholders.
              </p>
            )}
          </>
        ))}
    </section>
  );
}
