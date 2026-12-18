'use client';
import { useState } from 'react';
import { ArrowDown, ArrowUp, Copy, Plus, Trash2, X } from 'lucide-react';
import { FOLLOW_UP_MAX, isChoice, kinds, labels, MAX_QUESTIONS, newQuestion, optionsFor, settingsOf, TEXT_MAX, type Definition, type Question } from '@/backend/lib/hr-forms/schema';
import { button, card, field, label, muted } from './styles';

const icon = 'inline-flex size-10 items-center justify-center rounded-full text-slate-600 hover:bg-slate-100 disabled:opacity-40 dark:text-slate-300 dark:hover:bg-slate-800';

export function Switch({ checked, onChange, label: name }: { checked: boolean; onChange: (next: boolean) => void; label: string }) {
  return <button type="button" role="switch" aria-checked={checked} aria-label={name} onClick={() => onChange(!checked)}
    className={'relative inline-flex h-7 w-12 shrink-0 items-center rounded-full p-0.5 transition-colors ' + (checked ? 'bg-[#587e85]' : 'bg-slate-300 dark:bg-slate-600')}>
    <span className={'size-6 rounded-full bg-white shadow transition-transform ' + (checked ? 'translate-x-5' : '')} />
  </button>;
}

export default function QuestionEditor({ form, onChange }: { form: Definition; onChange: (next: Definition) => void }) {
  const [active, setActive] = useState(form.questions[0]?.id ?? '');
  const settings = settingsOf(form);
  const setQuestions = (questions: Question[]) => onChange({ ...form, questions });
  function edit(id: string, values: Partial<Question>) {
    setQuestions(form.questions.map(q => q.id === id ? { ...q, ...values } : q));
  }
  // An empty number box means no value: the highest limit, or no points.
  const number = (value: string) => value === '' ? undefined : Number(value);
  function move(index: number, offset: number) {
    const next = [...form.questions];
    [next[index], next[index + offset]] = [next[index + offset], next[index]];
    setQuestions(next);
  }
  function setOption(q: Question, index: number, value: string) {
    const options = q.options.map((o, j) => j === index ? value : o);
    edit(q.id, { options, correct: q.correct?.map(c => c === q.options[index] ? value : c) });
  }
  function toggleCorrect(q: Question, option: string) {
    const has = q.correct?.includes(option);
    edit(q.id, { correct: q.kind === 'checkbox' ? (has ? q.correct!.filter(c => c !== option) : [...(q.correct ?? []), option]) : has ? [] : [option] });
  }
  return <div className="space-y-4">
    <section className={card + ' space-y-3 border-t-[10px] border-t-[#587e85] p-6 sm:px-8'}>
      <label className="block"><span className="sr-only">Form title</span>
        <input aria-label="Form title" className="w-full border-0 border-b border-slate-200 bg-transparent pb-2 text-3xl font-semibold text-slate-900 outline-none focus:border-[#587e85] dark:border-slate-700 dark:text-white"
          maxLength={180} value={form.title} placeholder="Form title" onChange={e => onChange({ ...form, title: e.target.value })} /></label>
      <label className="block"><span className="sr-only">Description</span>
        <textarea aria-label="Description" rows={1} className="w-full resize-y border-0 border-b border-slate-200 bg-transparent pb-2 text-slate-700 outline-none focus:border-[#587e85] dark:border-slate-700 dark:text-slate-200"
          maxLength={3000} value={form.description} placeholder="Form description" onChange={e => onChange({ ...form, description: e.target.value })} /></label>
    </section>
    {form.questions.map((q, i) => {
      const quizzed = settings.quiz && q.kind !== 'paragraph' && q.kind !== 'date';
      return <section key={q.id} aria-label={'Question ' + (i + 1)} onFocusCapture={() => setActive(q.id)} onClick={() => setActive(q.id)}
        className={card + ' space-y-4 border-l-[6px] p-5 sm:px-7 ' + (active === q.id ? 'border-l-[#587e85]' : 'border-l-transparent')}>
        <div className="grid items-center gap-3 sm:grid-cols-[minmax(0,1fr)_12rem]">
          <label className="block"><span className="sr-only">Question {i + 1}</span>
            <input aria-label={'Question ' + (i + 1)} className="h-12 w-full border-0 border-b-2 border-slate-200 bg-slate-50 px-3 text-base text-slate-900 outline-none focus:border-[#587e85] dark:border-slate-700 dark:bg-slate-800 dark:text-white"
              value={q.label} maxLength={300} placeholder="Question" onChange={e => edit(q.id, { label: e.target.value })} /></label>
          <label className="block"><span className="sr-only">Question type</span><select aria-label="Question type" className={field + ' h-12'} value={q.kind}
            onChange={e => { const kind = e.target.value as Question['kind'];
              edit(q.id, { kind, maxLength: undefined, correct: undefined, options: isChoice(kind) ? (q.options.length ? q.options : ['Option 1','Option 2']) : [] }); }}>
            {kinds.map(k => <option key={k} value={k}>{labels[k]}</option>)}
          </select></label>
        </div>
        {isChoice(q.kind) && <div className="space-y-1" role="group" aria-label={'Options for question ' + (i + 1)}>
          {q.options.map((option, j) => <div key={j} className="flex items-center gap-3">
            <span aria-hidden="true" className={'size-[18px] shrink-0 border-2 border-slate-400 ' + (q.kind === 'checkbox' ? 'rounded' : q.kind === 'choice' ? 'rounded-full' : 'border-0 text-center text-sm text-slate-500')}>{q.kind === 'dropdown' ? j + 1 + '.' : ''}</span>
            <input aria-label={'Option ' + (j + 1)} className="h-10 min-w-0 flex-1 border-0 border-b border-transparent bg-transparent text-slate-900 outline-none hover:border-slate-200 focus:border-[#587e85] dark:text-white"
              maxLength={160} value={option} onChange={e => setOption(q, j, e.target.value)} />
            {quizzed && <label className="flex items-center gap-1 text-sm text-slate-600 dark:text-slate-300">
              <input type="checkbox" className="accent-[#587e85]" checked={!!q.correct?.includes(option)} onChange={() => toggleCorrect(q, option)} />Correct</label>}
            <button type="button" className={icon} aria-label={'Remove option ' + (j + 1)} disabled={q.options.length <= 2}
              onClick={() => edit(q.id, { options: q.options.filter((_, k) => k !== j), correct: q.correct?.filter(c => c !== option) })}><X size={16} /></button>
          </div>)}
          {q.options.length < 50 && <button type="button" className="ml-[30px] min-h-10 text-sm font-semibold text-[#587e85] hover:underline"
            onClick={() => edit(q.id, { options: [...q.options, 'Option ' + (q.options.length + 1)] })}>Add option</button>}
        </div>}
        {(q.kind === 'short' || q.kind === 'paragraph') && <label className={label + ' sm:w-56'}>
          <span>Maximum characters <span className="font-normal text-slate-500">(up to {TEXT_MAX[q.kind].toLocaleString()})</span></span>
          <input type="number" inputMode="numeric" min={1} max={TEXT_MAX[q.kind]} className={field} value={q.maxLength ?? ''} placeholder={String(TEXT_MAX[q.kind])}
            onChange={e => edit(q.id, { maxLength: number(e.target.value) })} /></label>}
        {q.kind === 'scale' && <div className="grid gap-3 sm:grid-cols-3">
          <label className={label}><span>Scale</span><select className={field} value={q.scaleMax}
            onChange={e => edit(q.id, { scaleMax: Number(e.target.value), correct: undefined })}>
            {Array.from({ length: 9 }, (_, j) => <option key={j} value={j + 2}>1 to {j + 2}</option>)}</select></label>
          <label className={label}><span>Label for 1</span><input maxLength={80} className={field} value={q.lowLabel}
            onChange={e => edit(q.id, { lowLabel: e.target.value })} /></label>
          <label className={label}><span>Label for {q.scaleMax}</span><input maxLength={80} className={field} value={q.highLabel}
            onChange={e => edit(q.id, { highLabel: e.target.value })} /></label>
        </div>}
        {quizzed && <div className="grid gap-3 rounded-xl bg-amber-50 p-3 sm:grid-cols-[8rem_minmax(0,1fr)] dark:bg-amber-950/30">
          <label className={label}><span>Points</span><input type="number" inputMode="numeric" min={0} max={100} className={field}
            value={q.points ?? ''} placeholder="0" onChange={e => edit(q.id, { points: number(e.target.value) })} /></label>
          {q.kind === 'short' ? <label className={label}><span>Accepted answers (one per line, not case-sensitive)</span>
            <textarea className={field} rows={2} value={(q.correct ?? []).join('\n')}
              onChange={e => edit(q.id, { correct: e.target.value.split('\n').filter((line, k, all) => line.trim() || k === all.length - 1) })} /></label>
            : q.kind === 'scale' ? <label className={label}><span>Correct answer</span><select className={field} value={q.correct?.[0] ?? ''}
              onChange={e => edit(q.id, { correct: e.target.value ? [e.target.value] : [] })}><option value="">None</option>
              {optionsFor(q).map(o => <option key={o}>{o}</option>)}</select></label>
            : <p className={muted + ' self-end'}>Tick the correct {q.kind === 'checkbox' ? 'options' : 'option'} above.</p>}
        </div>}
        <div className="space-y-3 rounded-xl border border-dashed border-[#587e85]/40 bg-[#587e85]/5 p-3">
          <label className={muted + ' flex flex-wrap items-center gap-2 font-semibold'}>
            <input type="checkbox" className="accent-[#587e85]" checked={!!q.followUp} onChange={e => edit(q.id, { followUp: e.target.checked })} />
            Add a follow-up text box <span className="font-normal">(always optional for the person filling it)</span>
          </label>
          {q.followUp && <div className="grid items-end gap-3 sm:grid-cols-[minmax(0,1fr)_14rem]">
            <label className={label}><span>What should the text box ask?</span>
              <input className={field} maxLength={200} value={q.followUpPrompt ?? ''} placeholder="e.g. What are your suggestions on this?"
                onChange={e => edit(q.id, { followUpPrompt: e.target.value })} /></label>
            <label className={label}><span>Maximum characters <span className="font-normal text-slate-500">(up to {FOLLOW_UP_MAX})</span></span>
              <input type="number" inputMode="numeric" min={1} max={FOLLOW_UP_MAX} className={field} value={q.followUpMax ?? ''} placeholder={String(FOLLOW_UP_MAX)}
                onChange={e => edit(q.id, { followUpMax: number(e.target.value) })} /></label>
          </div>}
        </div>
        <div className="flex flex-wrap items-center justify-end gap-1 border-t border-slate-100 pt-3 dark:border-slate-800">
          <button type="button" aria-label="Move question up" className={icon} disabled={!i} onClick={() => move(i, -1)}><ArrowUp size={18} /></button>
          <button type="button" aria-label="Move question down" className={icon} disabled={i === form.questions.length - 1} onClick={() => move(i, 1)}><ArrowDown size={18} /></button>
          <button type="button" aria-label="Duplicate question" className={icon} disabled={form.questions.length >= MAX_QUESTIONS}
            onClick={() => { const next = [...form.questions]; next.splice(i + 1, 0, { ...q, id: crypto.randomUUID() }); setQuestions(next); }}><Copy size={18} /></button>
          <button type="button" aria-label="Remove question" className={icon} disabled={form.questions.length <= 1}
            onClick={() => setQuestions(form.questions.filter(item => item.id !== q.id))}><Trash2 size={18} /></button>
          <span aria-hidden="true" className="mx-2 h-7 w-px bg-slate-200 dark:bg-slate-700" />
          <label className="flex items-center gap-3 text-sm font-semibold text-slate-700 dark:text-slate-200">Required
            <input type="checkbox" className="size-5 accent-[#587e85]" checked={q.required} onChange={e => edit(q.id, { required: e.target.checked })} /></label>
        </div>
      </section>;
    })}
    <button type="button" className={button + ' mx-auto flex rounded-full'} disabled={form.questions.length >= MAX_QUESTIONS}
      onClick={() => { const q = newQuestion(settings.requiredDefault); setQuestions([...form.questions, q]); setActive(q.id); }}><Plus size={16} />Add question</button>
  </div>;
}
