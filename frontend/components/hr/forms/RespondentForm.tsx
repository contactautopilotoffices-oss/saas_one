'use client';

import { SkeletonList } from '@/frontend/components/ui/Skeleton';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { CheckCircle2 } from 'lucide-react';
import Image from 'next/image';
import { answerLimit, EMAIL_KEY, followUpKey, followUpLimit, hasFollowUp, optionsFor, scoreOf, settingsOf, validateAnswers, type Answers, type Breakdown, type Definition, type PublicForm, type Submitted } from '@/backend/lib/hr-forms/schema';
import { card, field, primary } from './styles';
import { formRequest } from './request';

const shuffled = <T,>(items: T[]) => {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [out[i], out[j]] = [out[j], out[i]]; }
  return out;
};
const filled = (value: Answers[string] | undefined) => Array.isArray(value) ? value.length > 0 : !!value?.trim();

export function SummaryBars({ breakdowns }: { breakdowns: Breakdown[] }) {
  return <div className="space-y-4">{breakdowns.map((b, i) => <div key={i} className="space-y-2">
    <h3 className="break-words text-sm font-bold">{b.question.label}</h3>
    {optionsFor(b.question).map(option => {
      const count = Object.hasOwn(b.counts, option) ? b.counts[option] : 0;
      const pct = b.answered ? Math.round(100 * count / b.answered) : 0;
      return <div key={option} className="space-y-1"><div className="flex justify-between gap-2 text-sm"><span className="break-all">{option}</span>
        <span className="shrink-0 tabular-nums">{count} ({pct}%)</span></div>
        <div className="h-1.5 rounded-full bg-slate-100 dark:bg-slate-800"><div className="h-full rounded-full bg-[#587e85]" style={{ width: pct + '%' }} /></div></div>;
    })}
  </div>)}</div>;
}

export function RespondentForm({ form, onSubmit, draftKey, onAnother }: {
  form: Definition; onSubmit?: (answers: Answers) => Promise<Submitted>; draftKey?: string; onAnother?: () => void;
}) {
  const settings = settingsOf(form);
  const saveKey = draftKey && !settings.noAutosave ? 'hr-form-draft:' + draftKey : '';
  const [answers, setAnswers] = useState<Answers>(() => {
    if (!saveKey) return {};
    try { const saved = JSON.parse(window.localStorage.getItem(saveKey) ?? '{}'); return saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {}; }
    catch { return {}; }
  });
  const [order] = useState(() => settings.shuffle ? shuffled(form.questions) : form.questions);
  const questions = settings.shuffle ? order.map(q => form.questions.find(x => x.id === q.id) ?? q) : form.questions;
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<Submitted | null>(null);
  useEffect(() => {
    if (!saveKey) return;
    try { window.localStorage.setItem(saveKey, JSON.stringify(answers)); } catch { /* Saving a draft is only a convenience. */ }
  }, [saveKey, answers]);
  function change(id: string, value: string | string[]) { setAnswers(current => ({ ...current, [id]: value })); }
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setError('');
    setBusy(true);
    try {
      const result = validateAnswers(form.questions, answers, settings);
      const outcome = onSubmit ? await onSubmit(result)
        : { received: true as const, thank_you_message: form.thank_you_message, score: settings.quiz ? scoreOf(form.questions, result) ?? undefined : undefined };
      if (saveKey) try { window.localStorage.removeItem(saveKey); } catch { /* ignore */ }
      setDone(outcome);
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not send your answers. Try again.'); }
    finally { setBusy(false); }
  }
  if (done) return <div role="status" className={card + ' space-y-3 p-7'}><CheckCircle2 className="text-primary" />
    <h2 className="text-xl font-semibold">{onSubmit ? 'Your response was recorded.' : 'Preview complete'}</h2>
    <p className="whitespace-pre-wrap break-words text-text-secondary">{done.thank_you_message || 'Thank you for completing ' + form.title + '.'}</p>
    {done.score && <p className="rounded-xl bg-[#587e85]/10 px-4 py-3 font-semibold">Your score: {done.score.score} / {done.score.total}</p>}
    {!onSubmit && <p className="text-sm text-text-secondary">Preview answers are not saved.</p>}
    {done.summary && done.summary.length > 0 && <section className="space-y-3 border-t border-border pt-4"><h3 className="font-bold">Results so far</h3><SummaryBars breakdowns={done.summary} /></section>}
    {settings.anotherLink && onSubmit && <button type="button" className="font-semibold text-[#587e85] underline" onClick={() => { setAnswers({}); setDone(null); onAnother?.(); }}>Submit another response</button>}
  </div>;
  const answered = questions.filter(q => filled(answers[q.id])).length;
  return <form onSubmit={submit} className="space-y-4">
    <header className={card + ' border-t-[10px] border-t-[#587e85] p-6'}>
      <h1 className="break-words text-2xl font-bold">{form.title}</h1>
      {form.welcome_message && <p className="mt-2 whitespace-pre-wrap break-words text-text-primary">{form.welcome_message}</p>}
      {form.description && <p className="mt-2 whitespace-pre-wrap break-words text-text-secondary">{form.description}</p>}
    </header>
    {settings.progressBar && <div className="sticky top-0 z-10 rounded-xl bg-white/95 p-3 shadow-sm dark:bg-slate-900/95" role="progressbar"
      aria-label="Questions answered" aria-valuemin={0} aria-valuemax={questions.length} aria-valuenow={answered}>
      <div className="mb-1 flex justify-between text-xs text-text-secondary"><span>Progress</span><span>{answered} of {questions.length} answered</span></div>
      <div className="h-2 rounded-full bg-slate-100 dark:bg-slate-800"><div className="h-full rounded-full bg-[#587e85] transition-all" style={{ width: (questions.length ? 100 * answered / questions.length : 0) + '%' }} /></div>
    </div>}
    {settings.collectEmail === 'input' && <label className={card + ' block p-5'}>
      <span className="mb-3 block font-semibold">Email<span className="ml-1 text-error" aria-label="required">*</span></span>
      <input type="email" required disabled={busy} maxLength={254} autoComplete="email" className={field}
        value={typeof answers[EMAIL_KEY] === 'string' ? answers[EMAIL_KEY] as string : ''} onChange={e => change(EMAIL_KEY, e.target.value)} />
    </label>}
    {questions.map(q => {
      const value = answers[q.id];
      const selected = Array.isArray(value) ? value : [];
      const text = typeof value === 'string' ? value : '';
      const label = <>{q.label}{settings.quiz && q.points ? <span className="ml-2 text-sm font-normal text-text-secondary">{q.points} {q.points === 1 ? 'point' : 'points'}</span> : null}{q.required && <span className="ml-1 text-error" aria-label="required">*</span>}</>;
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
      {error ? <p role="alert">{error}</p> : !form ? <SkeletonList rows={5} columns={1} label="Loading form…" /> :
        <RespondentForm form={form} onSubmit={async answers => {
          receipt.current ||= crypto.randomUUID();
          return formRequest<Submitted>(endpoint, { id: receipt.current, version: form.version, answers });
        }} draftKey={token + ':' + form.version} onAnother={() => { receipt.current = ''; }} />}
    </div>
  </main>;
}
