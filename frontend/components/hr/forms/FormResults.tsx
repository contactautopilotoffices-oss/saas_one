'use client';
import { Sparkles } from 'lucide-react';
import { EMAIL_KEY, followUpKey, optionsFor, PAGE_SIZE, scoreOf, settingsOf, type Detail } from '@/backend/lib/hr-forms/schema';
import { button, card, muted, primary } from './styles';

export function FormSummary({ data }: { data: Detail }) {
  return <section className={card + ' min-w-0 space-y-4 p-5'} aria-label="Response summary">
    <h2 className="font-bold">Response summary</h2>
    <div className="rounded-xl bg-[#587e85]/10 px-4 py-3"><strong className="text-3xl">{data.form.response_count}</strong>
      <p className={muted}>{data.form.response_count === 1 ? 'response' : 'responses'}</p></div>
    {data.breakdowns.map((b, i) => <div key={i} className="space-y-2 border-t border-border pt-3">
      <h3 className="break-words text-sm font-bold">{b.question.label}</h3>
      <p className={muted}>{b.answered} answered</p>
      {optionsFor(b.question).map(option => {
        const count = Object.hasOwn(b.counts, option) ? b.counts[option] : 0;
        const percentage = Math.round(100 * count / b.answered);
        return <div key={option} className="space-y-1"><div className="flex justify-between gap-2 text-sm">
          <span className="break-all">{option}</span><span className="shrink-0 tabular-nums">{count} ({percentage}%)</span>
        </div><div className="h-1.5 rounded-full bg-slate-100 dark:bg-slate-800"><div className="h-full rounded-full bg-[#587e85]" style={{ width: percentage + '%' }} /></div></div>;
      })}
    </div>)}
  </section>;
}

export default function FormResults({ data, page, setPage, onAnalyse, busy, part }: {
  data: Detail; page: number; setPage: (page: number) => void; onAnalyse: () => void; busy: boolean; part: 'summary' | 'individual';
}) {
  const { form, responses } = data;
  const overview = form.overview;
  const quiz = settingsOf(form).quiz;
  if (part === 'summary') return <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(240px,34%)]">
    <div className="min-w-0 space-y-4">
      <section className={card + ' space-y-4 p-5'}>
        <div className="flex flex-wrap items-center justify-between gap-3"><h2 className="flex items-center gap-2 font-bold"><Sparkles size={18} className="text-[#587e85]" />AI overview</h2>
          <button className={primary} disabled={!form.response_count || busy} onClick={onAnalyse}>
            {busy ? 'Please wait…' : overview ? 'Refresh analysis' : 'Analyze responses'}</button></div>
        {overview ? <>
          <p className={muted}>Based on {overview.through} responses · Written excerpts from {overview.sampled} responses · {new Date(overview.at).toLocaleString()}</p>
          {overview.through < form.response_count && <p role="status" className="text-sm font-semibold">{form.response_count - overview.through} new responses since this analysis.</p>}
          <p className="whitespace-pre-wrap break-words">{overview.summary}</p>
          {overview.themes.map((theme, i) => <details key={i} className="rounded-xl border border-border px-4 py-3">
            <summary className="cursor-pointer font-semibold">{theme.title}</summary>
            {theme.sources.map((s, j) => <blockquote key={j} className="mt-3 border-l-2 border-[#587e85] pl-3">
              <p className={muted}>Response {s.number} · {s.question}</p><p className="whitespace-pre-wrap break-words">{s.text}</p>
            </blockquote>)}</details>)}
        </> : <p className={muted}>{form.response_count ? 'Summarize patterns and review the comments behind each theme.' : 'Analysis becomes available after the first response.'}</p>}
      </section>
    </div><FormSummary data={data} />
  </div>;
  return <div className="min-w-0 space-y-4">
      <section className={card + ' space-y-3 p-5'}>
        <h2 className="font-bold">Individual responses</h2>
        {!responses.length && <p className={muted}>No responses on this page.</p>}
        {responses.map(r => <details key={r.number} className="rounded-xl border border-border p-4">
          <summary className="cursor-pointer text-sm font-bold">Response {r.number} <span className="ml-2 font-normal text-text-secondary">{new Date(r.submitted_at).toLocaleString()}</span>
            {quiz && (() => { const s = scoreOf(r.questions, r.answers); return s ? <span className="ml-2 rounded-full bg-[#587e85]/10 px-2 py-0.5 font-semibold">{s.score} / {s.total}</span> : null; })()}</summary>
          {typeof r.answers[EMAIL_KEY] === 'string' && <p className={muted + ' mt-3'}>Email: <span className="text-text-primary">{r.answers[EMAIL_KEY] as string}</span></p>}
          <dl className="mt-4 space-y-3">{r.questions.map(q => <div key={q.id}>
            <dt className={muted}>{q.label}</dt><dd className="whitespace-pre-wrap break-words">{Array.isArray(r.answers[q.id]) ? (r.answers[q.id] as string[]).join(', ') : r.answers[q.id] || 'No answer'}</dd>
            {typeof r.answers[followUpKey(q.id)] === 'string' && <dd className="mt-1 border-l-2 border-[#587e85] pl-3">
              <span className={muted}>{q.followUpPrompt || 'Follow-up'}</span>
              <p className="whitespace-pre-wrap break-words">{r.answers[followUpKey(q.id)] as string}</p></dd>}
          </div>)}</dl>
        </details>)}
        {(page > 0 || form.response_count > PAGE_SIZE) && <div className="flex items-center gap-2">
          <button className={button} disabled={!page || busy} onClick={() => setPage(page - 1)}>Previous</button>
          <span className={muted}>Page {page + 1}</span>
          <button className={button} disabled={(page + 1) * PAGE_SIZE >= form.response_count || busy} onClick={() => setPage(page + 1)}>Next</button>
        </div>}
      </section>
  </div>;
}
