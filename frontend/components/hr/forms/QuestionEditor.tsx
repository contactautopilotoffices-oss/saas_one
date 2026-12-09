'use client';
import { ArrowDown, ArrowUp, Copy, Plus, Trash2 } from 'lucide-react';
import { FOLLOW_UP_MAX, isChoice, kinds, labels, MAX_QUESTIONS, newQuestion, TEXT_MAX, type Definition, type Question } from '@/backend/lib/hr-forms/schema';
import { button, card, field, label, muted } from './styles';

export default function QuestionEditor({ form, onChange }: { form: Definition; onChange: (next: Definition) => void }) {
  const setQuestions = (questions: Question[]) => onChange({ ...form, questions });
  function edit(id: string, values: Partial<Question>) {
    setQuestions(form.questions.map(q => q.id === id ? { ...q, ...values } : q));
  }
  // An empty limit box means the highest limit for that kind.
  const limit = (value: string) => value === '' ? undefined : Number(value);
  function move(index: number, offset: number) {
    const next = [...form.questions];
    [next[index], next[index + offset]] = [next[index + offset], next[index]];
    setQuestions(next);
  }
  return <div className="space-y-4">
    <section className={card + ' space-y-4 border-t-4 border-t-[#587e85] p-5'}>
      <label className={label}><span>Form title</span><input className={field + ' font-bold'} maxLength={180}
        value={form.title} onChange={e => onChange({ ...form, title: e.target.value })} /></label>
      <label className={label}><span>Description</span><textarea className={field} rows={2} maxLength={3000}
        value={form.description} onChange={e => onChange({ ...form, description: e.target.value })} /></label>
      <label className={label}><span>Welcome message</span><textarea className={field} rows={2} maxLength={3000}
        placeholder="Optional introduction shown at the top of the form" value={form.welcome_message ?? ''}
        onChange={e => onChange({ ...form, welcome_message: e.target.value })} /></label>
      <label className={label}><span>Thank-you message</span><textarea className={field} rows={2} maxLength={3000}
        placeholder="Optional message shown after submission" value={form.thank_you_message ?? ''}
        onChange={e => onChange({ ...form, thank_you_message: e.target.value })} /></label>
    </section>
    {form.questions.map((q, i) => <section key={q.id} className={card + ' space-y-4 p-5'} aria-label={'Question ' + (i + 1)}>
      <div className="grid items-end gap-3 sm:grid-cols-[minmax(0,1fr)_10rem]">
        <label className={label}><span>Question {i + 1}</span><input className={field} value={q.label} maxLength={300}
          placeholder="Enter your question" onChange={e => edit(q.id, { label: e.target.value })} /></label>
        <label className={label}><span>Question type</span><select className={field} value={q.kind}
          onChange={e => { const kind = e.target.value as Question['kind'];
            edit(q.id, { kind, maxLength: undefined, options: isChoice(kind) ? (q.options.length ? q.options : ['Option 1','Option 2']) : [] }); }}>
          {kinds.map(k => <option key={k} value={k}>{labels[k]}</option>)}
        </select></label>
      </div>
      {isChoice(q.kind) && <label className={label}><span>Options (one per line)</span>
        <textarea className={field} rows={Math.min(6, Math.max(2, q.options.length))} value={q.options.join('\n')}
          onChange={e => edit(q.id, { options: e.target.value.split('\n') })} /></label>}
      {(q.kind === 'short' || q.kind === 'paragraph') && <label className={label + ' sm:w-56'}>
        <span>Maximum characters <span className="font-normal text-slate-500">(up to {TEXT_MAX[q.kind].toLocaleString()})</span></span>
        <input type="number" inputMode="numeric" min={1} max={TEXT_MAX[q.kind]} className={field} value={q.maxLength ?? ''} placeholder={String(TEXT_MAX[q.kind])}
          onChange={e => edit(q.id, { maxLength: limit(e.target.value) })} /></label>}
      {q.kind === 'scale' && <div className="grid gap-3 sm:grid-cols-3">
        <label className={label}><span>Scale</span><select className={field} value={q.scaleMax}
          onChange={e => edit(q.id, { scaleMax: Number(e.target.value) })}>
          {Array.from({ length: 9 }, (_, j) => <option key={j} value={j + 2}>1 to {j + 2}</option>)}</select></label>
        <label className={label}><span>Label for 1</span><input maxLength={80} className={field} value={q.lowLabel}
          onChange={e => edit(q.id, { lowLabel: e.target.value })} /></label>
        <label className={label}><span>Label for {q.scaleMax}</span><input maxLength={80} className={field} value={q.highLabel}
          onChange={e => edit(q.id, { highLabel: e.target.value })} /></label>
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
              onChange={e => edit(q.id, { followUpMax: limit(e.target.value) })} /></label>
        </div>}
      </div>
      <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3 dark:border-slate-800">
        <label className={muted + ' mr-auto flex items-center gap-2 font-semibold'}>
          <input type="checkbox" className="accent-[#587e85]" checked={q.required} onChange={e => edit(q.id, { required: e.target.checked })} /> Required
        </label>
        <button type="button" aria-label="Move question up" className={button} disabled={!i} onClick={() => move(i, -1)}><ArrowUp size={15} /></button>
        <button type="button" aria-label="Move question down" className={button} disabled={i === form.questions.length - 1} onClick={() => move(i, 1)}><ArrowDown size={15} /></button>
        <button type="button" aria-label="Duplicate question" className={button} disabled={form.questions.length >= MAX_QUESTIONS}
          onClick={() => { const next = [...form.questions]; next.splice(i + 1, 0, { ...q, id: crypto.randomUUID() }); setQuestions(next); }}><Copy size={15} /></button>
        <button type="button" aria-label="Remove question" className={button}
          onClick={() => setQuestions(form.questions.filter(item => item.id !== q.id))}><Trash2 size={15} /></button>
      </div>
    </section>)}
    <button type="button" className={button} disabled={form.questions.length >= MAX_QUESTIONS}
      onClick={() => setQuestions([...form.questions, newQuestion()])}><Plus size={16} />Add question</button>
  </div>;
}
