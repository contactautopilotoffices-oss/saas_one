'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { CheckCircle2 } from 'lucide-react';
import Image from 'next/image';
import { answerLimit, followUpKey, followUpLimit, hasFollowUp, optionsFor, validateAnswers, type Answers, type Definition, type PublicForm } from '@/backend/lib/hr-forms/schema';
import { card, field, primary } from './styles';
import { formRequest } from './request';

export function RespondentForm({ form, onSubmit }: { form: Definition; onSubmit?: (answers: Answers) => Promise<string> }) {
  const [answers, setAnswers] = useState<Answers>({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmation, setConfirmation] = useState<string | null>(null);
  function change(id: string, value: string | string[]) { setAnswers(current => ({ ...current, [id]: value })); }
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setError('');
    setBusy(true);
    try {
      const result = validateAnswers(form.questions, answers);
      setConfirmation(onSubmit ? await onSubmit(result) : form.thank_you_message ?? '');
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not send your answers. Try again.'); }
    finally { setBusy(false); }
  }
  if (confirmation !== null) return <div role="status" className={card + ' p-7'}><CheckCircle2 className="mb-3 text-primary" />
    <h2 className="text-xl font-semibold">{onSubmit ? 'Your response was recorded.' : 'Preview complete'}</h2>
    <p className="mt-2 whitespace-pre-wrap break-words text-text-secondary">{confirmation || 'Thank you for completing ' + form.title + '.'}</p>
    {!onSubmit && <p className="mt-2 text-sm text-text-secondary">Preview answers are not saved.</p>}
  </div>;
  return <form onSubmit={submit} className="space-y-4">
    <header className={card + ' border-t-4 border-t-[#587e85] p-6'}>
      <h1 className="break-words text-2xl font-bold">{form.title}</h1>
      {form.welcome_message && <p className="mt-2 whitespace-pre-wrap break-words text-text-primary">{form.welcome_message}</p>}
      {form.description && <p className="mt-2 whitespace-pre-wrap break-words text-text-secondary">{form.description}</p>}
    </header>
    {form.questions.map(q => {
      const value = answers[q.id];
      const selected = Array.isArray(value) ? value : [];
      const text = typeof value === 'string' ? value : '';
      const label = <>{q.label}{q.required && <span className="ml-1 text-error" aria-label="required">*</span>}</>;
      return <div key={q.id} className={card + ' min-w-0 p-5'}>
        {['choice','checkbox','scale'].includes(q.kind) ? <fieldset disabled={busy}>
          <legend className="mb-3 break-words font-semibold">{label}</legend>
          <div className={q.kind === 'scale' ? 'flex flex-wrap gap-2' : 'space-y-2'}>
            {optionsFor(q).map(option => <label key={option} className={'flex items-center gap-2 break-words ' + (q.kind === 'scale' ? 'rounded-xl border border-border px-3 py-2' : '')}>
              <input className="accent-[#587e85]" type={q.kind === 'checkbox' ? 'checkbox' : 'radio'} name={q.id} required={q.required && q.kind !== 'checkbox'}
                checked={q.kind === 'checkbox' ? selected.includes(option) : text === option} value={option}
                onChange={e => change(q.id, q.kind === 'checkbox' ? (e.target.checked ? [...selected, option] : selected.filter(x => x !== option)) : option)} />
              {option}
            </label>)}
          </div>
          {q.kind === 'scale' && (q.lowLabel || q.highLabel) && <p className="mt-2 text-sm text-text-secondary">
            {[q.lowLabel && '1 · ' + q.lowLabel, q.highLabel && q.scaleMax + ' · ' + q.highLabel].filter(Boolean).join(' / ')}
          </p>}
        </fieldset> : <label className="block">
          <span className="mb-3 block break-words font-semibold">{label}</span>
          {q.kind === 'paragraph' ? <textarea required={q.required} disabled={busy} rows={4} maxLength={answerLimit(q)}
            className={field} value={text} onChange={e => change(q.id, e.target.value)} />
            : q.kind === 'dropdown' ? <select required={q.required} disabled={busy} className={field}
              value={text} onChange={e => change(q.id, e.target.value)}><option value="">Choose an option</option>
              {q.options.map(o => <option key={o}>{o}</option>)}</select>
            : <input required={q.required} disabled={busy} type={q.kind === 'date' ? 'date' : 'text'} maxLength={q.kind === 'date' ? undefined : answerLimit(q)}
              className={field} value={text} onChange={e => change(q.id, e.target.value)} />}
          {(q.kind === 'short' || q.kind === 'paragraph') && <span className="mt-1 block text-right text-xs text-text-secondary">{text.length} / {answerLimit(q)}</span>}
        </label>}
        {hasFollowUp(q) && <label className="mt-4 block space-y-2 rounded-xl bg-[#587e85]/5 p-3">
          <span className="block break-words text-sm font-semibold">{q.followUpPrompt} <span className="font-normal text-text-secondary">(optional)</span></span>
          <textarea disabled={busy} rows={2} maxLength={followUpLimit(q)} className={field} placeholder="Type here if you like"
            value={typeof answers[followUpKey(q.id)] === 'string' ? answers[followUpKey(q.id)] as string : ''}
            onChange={e => change(followUpKey(q.id), e.target.value)} />
          <span className="block text-right text-xs text-text-secondary">{(typeof answers[followUpKey(q.id)] === 'string' ? (answers[followUpKey(q.id)] as string).length : 0)} / {followUpLimit(q)}</span>
        </label>}
      </div>;
    })}
    {error && <p role="alert" className="text-error">{error}</p>}
    <button className={primary} disabled={busy}>{busy ? 'Submitting…' : onSubmit ? 'Submit response' : 'Test submission'}</button>
  </form>;
}

export function PublicFormPage({ token }: { token: string }) {
  const [form, setForm] = useState<PublicForm | null>(null);
  const [error, setError] = useState('');
  const receipt = useRef('');
  const endpoint = '/api/public/hr-forms/' + encodeURIComponent(token);
  useEffect(() => {
    const controller = new AbortController();
    formRequest<PublicForm>(endpoint, undefined, controller.signal).then(setForm).catch(e => {
      if (!controller.signal.aborted) setError(e.message);
    });
    return () => controller.abort();
  }, [endpoint]);
  return <main className="min-h-screen bg-background p-4 text-text-primary sm:p-8">
    <div className="mx-auto max-w-2xl space-y-5">
      <Image src="/autopilot-logo-new.png" alt="Autopilot" width={500} height={135} unoptimized className="h-auto w-28 dark:invert" />
      {error ? <p role="alert">{error}</p> : !form ? <p role="status">Loading form…</p> :
        <RespondentForm form={form} onSubmit={async answers => {
          receipt.current ||= crypto.randomUUID();
          const result = await formRequest<{ thank_you_message?: string }>(endpoint, { id: receipt.current, version: form.version, answers });
          return result.thank_you_message ?? '';
        }} />}
    </div>
  </main>;
}
