'use client';
import { SkeletonList } from '@/frontend/components/ui/Skeleton';
import { useEffect, useRef, useState } from 'react';
import { Copy, Download, RefreshCw, Send, Sparkles, Trash2 } from 'lucide-react';
import type { Report } from '@/backend/lib/hr-forms/schema';
import { formRequest } from './request';
import { button, card, field, muted, primary, tab } from './styles';

const asText = (r: Report) => [r.title, ...r.sections.map(s => s.title + '\n' + s.body)].join('\n\n');

export default function FormReports({ endpoint, id, responses }: { endpoint: string; id: string; responses: number }) {
  const [reports, setReports] = useState<Report[] | null>(null);
  const [openId, setOpenId] = useState('');
  const [prompt, setPrompt] = useState('');
  const [ask, setAsk] = useState('');
  const [target, setTarget] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const creation = useRef('');
  useEffect(() => {
    const controller = new AbortController();
    formRequest<{ reports: Report[] }>(endpoint, { action: 'reports', id }, controller.signal)
      .then(r => { setReports(r.reports); setOpenId(o => o || r.reports[0]?.id || ''); })
      .catch(e => { if (!controller.signal.aborted) setError(e.message); });
    return () => controller.abort();
  }, [endpoint, id]);
  const open = reports?.find(r => r.id === openId) ?? null;
  const put = (report: Report) => { setReports(list => [report, ...(list ?? []).filter(r => r.id !== report.id)]); setOpenId(report.id); };
  async function run(body: Record<string, unknown>, done?: () => void) {
    if (busy) return;
    setBusy(true); setError(''); setNotice('');
    try { const { report } = await formRequest<{ report: Report }>(endpoint, { id, ...body }); put(report); done?.(); }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }
  function create(text: string) {
    creation.current ||= crypto.randomUUID();
    void run({ action: 'report', reportId: creation.current, prompt: text }, () => { creation.current = ''; setPrompt(''); });
  }
  async function remove(report: Report) {
    if (busy) return;
    setBusy(true); setError('');
    try {
      await formRequest(endpoint, { action: 'reportDelete', id, reportId: report.id });
      setReports(list => (list ?? []).filter(r => r.id !== report.id)); setOpenId(''); setTarget(null);
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }
  function download(report: Report) {
    const url = URL.createObjectURL(new Blob([asText(report)], { type: 'text/plain;charset=utf-8' }));
    const link = Object.assign(document.createElement('a'), { href: url, download: report.title.replace(/[^\w\s-]/g, '').trim().slice(0, 80) + '.txt' });
    link.click(); URL.revokeObjectURL(url);
  }
  if (!responses) return <section className={card + ' p-5'}><p className={muted}>Reports become available after the first response.</p></section>;
  return <div className="space-y-4">
    <section className={card + ' space-y-3 p-5 sm:px-7'} aria-label="New report">
      <h2 className="flex items-center gap-2 font-bold"><Sparkles size={18} className="text-[#587e85]" />Reports</h2>
      <label className="block space-y-1.5"><span className="text-sm font-semibold">Describe the report you want, or leave it empty for a general report</span>
        <textarea className={field} rows={2} maxLength={2000} value={prompt} onChange={e => setPrompt(e.target.value)}
          placeholder="e.g. Why are people leaving, split by department, with the top three suggestions" /></label>
      <div className="flex flex-wrap gap-2">
        <button className={primary} disabled={busy} onClick={() => create(prompt.trim())}><Sparkles size={16} />{busy ? 'Working…' : prompt.trim() ? 'Write this report' : 'General report'}</button>
      </div>
      {reports && reports.length > 0 && <div className="flex flex-wrap gap-2 border-t border-slate-100 pt-3 dark:border-slate-800" role="group" aria-label="Saved reports">
        {reports.map(r => <button key={r.id} aria-pressed={r.id === openId} className={(r.id === openId ? primary : tab) + ' rounded-full'}
          onClick={() => { setOpenId(r.id); setTarget(null); }}>{r.title}</button>)}
      </div>}
    </section>
    {error && <p role="alert" className="text-error">{error}</p>}
    {notice && <p role="status" className={muted}>{notice}</p>}
    {!reports && !error && <SkeletonList rows={4} columns={3} label="Loading reports…" />}
    {open && <div className="flex flex-wrap items-start gap-4">
      <article className={card + ' min-w-0 flex-[999_1_420px] space-y-4 p-6 sm:px-8'} aria-label="Report">
        <div className="flex flex-wrap items-start gap-2">
          <div className="mr-auto min-w-0"><h2 className="break-words text-2xl font-bold">{open.title}</h2>
            <p className={muted}>From {open.through} responses{open.through < responses && ` · ${responses - open.through} newer responses are not included until you regenerate`} · version {open.version}</p></div>
          <button className={button} onClick={async () => { try { await navigator.clipboard.writeText(asText(open)); setNotice('Report copied.'); } catch { setNotice('Select the report text to copy it.'); } }}><Copy size={15} />Copy</button>
          <button className={button} onClick={() => download(open)}><Download size={15} />Download</button>
          <button className={button} aria-label="Delete report" disabled={busy} onClick={() => remove(open)}><Trash2 size={15} /></button>
        </div>
        {open.sections.map(s => <section key={s.id} className={'space-y-2 rounded-xl p-4 ' + (target === s.id ? 'bg-[#587e85]/10 ring-2 ring-[#587e85]' : 'bg-slate-50 dark:bg-slate-800/60')}>
          <div className="flex flex-wrap items-center gap-2"><h3 className="mr-auto break-words font-bold">{s.title}</h3>
            <button className="min-h-9 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-700 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-200"
              aria-pressed={target === s.id} onClick={() => setTarget(target === s.id ? null : s.id)}>{target === s.id ? 'Selected' : 'Change this part'}</button></div>
          <p className="whitespace-pre-wrap break-words leading-relaxed">{s.body}</p>
        </section>)}
      </article>
      <aside className={card + ' flex min-w-0 flex-[1_1_300px] flex-col gap-3 p-4'} aria-label="Ask AI about this report">
        <h2 className="font-bold">Ask AI</h2>
        <div className="max-h-96 space-y-2 overflow-y-auto">
          {open.chat.map((m, i) => <p key={i} className={'w-fit max-w-[92%] whitespace-pre-wrap break-words rounded-xl px-3 py-2 text-sm ' +
            (m.role === 'user' ? 'ml-auto bg-[#587e85] text-white' : 'bg-slate-100 dark:bg-slate-800')}>{m.text}</p>)}
        </div>
        {target && <p className="text-sm font-semibold text-[#3d5a60] dark:text-[#9fc0c6]">Changing only: {open.sections.find(s => s.id === target)?.title}</p>}
        <textarea aria-label="What should change?" className={field} rows={3} maxLength={2000} value={ask} onChange={e => setAsk(e.target.value)}
          placeholder="e.g. Make the summary shorter, or add a section on managers" />
        <div className="flex flex-wrap gap-2">
          <button className={primary + ' flex-1'} disabled={busy || !ask.trim()}
            onClick={() => run({ action: 'reportEdit', reportId: open.id, version: open.version, request: ask.trim(), target }, () => { setAsk(''); setTarget(null); })}>
            <Send size={15} />{busy ? 'Working…' : 'Send'}</button>
          <button className={button} disabled={busy} onClick={() => run({ action: 'reportRegenerate', reportId: open.id, version: open.version }, () => setTarget(null))}>
            <RefreshCw size={15} />Regenerate</button>
        </div>
        <p className="text-xs text-text-secondary">Edits change only what you ask for. The whole report is rewritten only when you press Regenerate or write a new report.</p>
      </aside>
    </div>}
  </div>;
}
