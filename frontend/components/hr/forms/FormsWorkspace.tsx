'use client';

import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ChevronRight, ClipboardList, Eye, Link2, Plus, RefreshCw, Sparkles } from 'lucide-react';
import { addImportedQuestions, definition, MAX_PASTE_LENGTH, newQuestion, PAGE_SIZE, type Definition, type Detail, type FormRow, type ManagedForm, type Overview } from '@/backend/lib/hr-forms/schema';
import FormResults, { FormSummary } from './FormResults';
import QuestionEditor from './QuestionEditor';
import { RespondentForm } from './RespondentForm';
import { formRequest } from './request';
import { button, card, field, label, muted, primary, tab } from './styles';

const statuses = { draft: 'Draft', open: 'Accepting responses', closed: 'Closed' };

export default function FormsWorkspace({ orgId, formId }: { orgId: string; formId?: string }) {
  const endpoint = '/api/hr/forms?orgId=' + encodeURIComponent(orgId);
  return <div className="w-full max-w-full space-y-5 pb-12 text-slate-900 dark:text-slate-100">
    {formId ? <Editor key={formId} endpoint={endpoint} id={formId} /> : <Library endpoint={endpoint} />}
  </div>;
}

function Library({ endpoint }: { endpoint: string }) {
  const [page, setPage] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const [data, setData] = useState<{ forms: FormRow[]; total: number } | null>(null);
  const [error, setError] = useState('');
  const [creating, setCreating] = useState(false);
  const creationId = useRef('');
  useEffect(() => {
    const controller = new AbortController();
    formRequest<{ forms: FormRow[]; total: number }>(endpoint + '&page=' + page, undefined, controller.signal)
      .then(setData).catch(e => { if (!controller.signal.aborted) setError(e.message); });
    return () => controller.abort();
  }, [endpoint, page, attempt]);
  function reload(next: number) {
    setData(null); setError(''); setPage(next); setAttempt(a => a + 1);
  }
  async function create() {
    setCreating(true); setError('');
    try {
      creationId.current ||= crypto.randomUUID();
      const { id } = await formRequest<{ id: string }>(endpoint, { action: 'create', id: creationId.current,
        form: { title: 'Untitled form', description: '', questions: [{ ...newQuestion(), label: 'Untitled question' }] } });
      window.location.assign('?form=' + id);
    } catch (e) { setError((e as Error).message); setCreating(false); }
  }
  return <>
    <header className="flex flex-wrap items-center justify-between gap-3">
      <h1 className="flex items-center gap-2 text-lg font-black tracking-tight sm:text-xl"><span className="rounded-xl bg-indigo-50 p-2 text-indigo-600 dark:bg-indigo-950/60 dark:text-indigo-400"><ClipboardList size={20} /></span>Forms</h1>
      <button className={primary} disabled={creating} onClick={create}><Plus size={17} />{creating ? 'Creating…' : 'Create form'}</button>
    </header>
    {error && <p role="alert" className="text-error">{error} <button className={button} onClick={() => reload(page)}>Refresh</button></p>}
    <section className={card + ' overflow-hidden'} aria-label="Organization forms">
      <div className="border-b border-slate-200 p-5 dark:border-slate-800"><h2 className="font-bold">All forms{data && ' (' + data.total + ')'}</h2></div>
      {!data ? <p role="status" className={muted + ' p-5'}>{error ? 'Forms unavailable.' : 'Loading forms…'}</p> :
        !data.forms.length ? <p className={muted + ' p-5'}>Create your first form to start collecting responses.</p> : data.forms.map(row =>
          <a key={row.id} href={'?form=' + row.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-slate-100 p-5 last:border-0 hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-800">
            <span className="min-w-0 flex-1"><strong className="block break-words">{row.title}</strong>
              <span className={muted}>Updated {new Date(row.updated_at).toLocaleDateString()}</span></span>
            <span className="rounded-full bg-slate-100 px-3 py-1 text-xs font-bold dark:bg-slate-800">{statuses[row.status]}</span>
            <span className={muted}>{row.response_count} {row.response_count === 1 ? 'response' : 'responses'}</span><ChevronRight size={16} />
          </a>)}
      {data && data.total > PAGE_SIZE && <div className="flex items-center gap-3 p-4">
        <button className={button} disabled={page === 0} onClick={() => reload(page - 1)}>Previous</button>
        <span className={muted}>Page {page + 1}</span><button className={button} disabled={(page + 1) * PAGE_SIZE >= data.total} onClick={() => reload(page + 1)}>Next</button>
      </div>}
    </section>
  </>;
}

function Editor({ endpoint, id }: { endpoint: string; id: string }) {
  const [data, setData] = useState<(Detail & { page: number }) | null>(null);
  const [draft, setDraft] = useState<ManagedForm | null>(null);
  const [view, setView] = useState<'Questions' | 'Responses' | 'Settings'>('Questions');
  const [preview, setPreview] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [page, setPage] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [pasted, setPasted] = useState('');
  const [filling, setFilling] = useState(false);
  const locked = busy || filling;
  useEffect(() => {
    const controller = new AbortController();
    formRequest<Detail>(endpoint + '&id=' + encodeURIComponent(id) + '&page=' + page, undefined, controller.signal)
      .then(result => setData({ ...result, page })).catch(e => { if (!controller.signal.aborted) setError(e.message); })
      .finally(() => { if (!controller.signal.aborted) setBusy(false); });
    return () => controller.abort();
  }, [endpoint, id, page, attempt]);
  useEffect(() => {
    if (!draft && !pasted) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [draft, pasted]);
  function refresh(next: number) {
    setError(''); setNotice(''); setBusy(true); setPage(next); setAttempt(a => a + 1);
  }
  const form = draft ?? data?.form;
  async function fillFromText() {
    if (!form || locked || !pasted.trim()) return;
    setFilling(true); setNotice(''); setError('');
    try {
      const imported = await formRequest<Definition>(endpoint, { action: 'importQuestions', id, text: pasted });
      setDraft(addImportedQuestions(form, imported));
      setPasted('');
      const count = imported.questions.length;
      setNotice(count ? `Added ${count} ${count === 1 ? 'question' : 'questions'}. Review your form and save your changes.` : 'Updated the form messages. Review and save your changes.');
    } catch (e) { setError((e as Error).message); }
    finally { setFilling(false); }
  }
  async function save(status: FormRow['status'], showLink = false) {
    if (!form || locked) return;
    setError(''); setNotice('');
    const valid = definition.safeParse(form);
    if (!valid.success) { setError(valid.error.issues[0].message); setView('Questions'); return; }
    setBusy(true);
    try {
      const saved = await formRequest<ManagedForm>(endpoint, { action: 'save', id, version: form.version, status, form: valid.data });
      setData(d => d && ({ ...d, form: saved })); setDraft(null); setSharing(showLink);
      setNotice(status === 'closed' ? 'Responses are closed.' : 'Form saved.');
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }
  async function analyse() {
    setError(''); setNotice(''); setBusy(true);
    try {
      const { overview } = await formRequest<{ overview: Overview }>(endpoint, { action: 'analyse', id });
      setData(d => d && ({ ...d, form: { ...d.form, overview } }));
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }
  const shareUrl = sharing && form ? window.location.origin + '/f/' + form.share_token : '';
  function showShare() {
    if (draft || form?.status !== 'open') { void save('open', true); return; }
    setSharing(true); setError(''); setNotice('');
  }
  const back = <a className={tab} href="?"><ArrowLeft size={16} />All forms</a>;
  if (!data || !form) return <>{back}<p role={error ? 'alert' : 'status'}>{error || 'Loading form…'}</p>
    {error && <button className={button} onClick={() => refresh(page)}>Retry</button>}</>;
  if (preview) return <div className="mx-auto max-w-2xl space-y-4">
    <button className={button} onClick={() => setPreview(false)}><ArrowLeft size={16} />Back to editor</button>
    <RespondentForm form={form} />
  </div>;
  return <>
    {back}
    <header className="flex flex-wrap items-center justify-between gap-4">
      <div className="min-w-0"><h1 className="break-words text-xl font-black tracking-tight">{form.title || 'Untitled form'}</h1>
        <p className={muted}>{statuses[data.form.status]}{draft && ' · Unsaved changes'}</p></div>
      <div className="flex flex-wrap gap-2">
        <button className={button} disabled={locked} onClick={() => {
          const valid = definition.safeParse(form);
          if (valid.success) { setError(''); setPreview(true); } else setError(valid.error.issues[0].message);
        }}><Eye size={16} />Preview</button>
        <button className={button} disabled={!draft || locked} onClick={() => save(form.status)}>Save changes</button>
        <button className={primary} disabled={locked} onClick={showShare}><Link2 size={16} />
          {form.status === 'draft' ? 'Publish & share' : form.status === 'closed' ? 'Reopen & share' : draft ? 'Save & share' : 'Share form'}</button>
      </div>
    </header>
    {error && <p role="alert" className="text-error">{error}</p>}
    {notice && <p role="status" className={muted}>{notice}</p>}
    {sharing && data.form.status === 'open' && <section className={card + ' space-y-3 p-5'}>
      <label className={label}>Respondent link<input className={field} readOnly value={shareUrl} onFocus={e => e.target.select()} /></label>
      <p className={muted}>Anyone with this link can submit a response.</p>
      <div className="flex flex-wrap gap-2"><button className={primary} onClick={async () => {
        try { await navigator.clipboard.writeText(shareUrl); setNotice('Link copied.'); }
        catch { setNotice('Select the respondent link above and copy it.'); }
      }}>Copy link</button><button className={button} onClick={() => setSharing(false)}>Done</button></div>
    </section>}
    <nav aria-label="Form sections" className="flex flex-wrap gap-1 border-b border-slate-200 pb-2 dark:border-slate-800">
      {(['Questions', 'Responses', 'Settings'] as const).map(name => <button key={name} disabled={filling} aria-current={view === name ? 'page' : undefined}
        className={view === name ? primary : tab} onClick={() => {
          if (name === 'Responses' && view !== name && !busy) refresh(0);
          setView(name);
        }}>{name}{name === 'Responses' && ' (' + data.form.response_count + ')'}</button>)}
    </nav>
    {view === 'Questions' ? <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(240px,30%)]">
      <fieldset disabled={locked} className="min-w-0 space-y-4">
        <section className={card + ' space-y-3 p-5'}>
          <label className={label}><span>Paste questions and options</span>
            <textarea className={field} rows={4} value={pasted} onChange={e => setPasted(e.target.value)}
              placeholder={'Which shift do you prefer? Morning / Evening / Night\nWhat would make your shift easier?'} /></label>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className={muted}>{pasted.trim().length > MAX_PASTE_LENGTH ? 'Paste up to 16,000 characters at a time.' : 'AI adds editable questions to this form.'}</p>
            <button type="button" className={primary} disabled={locked || !pasted.trim() || pasted.trim().length > MAX_PASTE_LENGTH} onClick={fillFromText}>
              <Sparkles size={16} />{filling ? 'Reading questions…' : 'Fill with AI'}</button>
          </div>
        </section>
        <QuestionEditor form={form} onChange={v => { setDraft({ ...form, ...v }); setNotice(''); }} />
      </fieldset>
      <FormSummary data={data} />
    </div> : view === 'Responses' ? <>
      <button className={button} disabled={busy} onClick={() => refresh(0)}><RefreshCw size={15} />Refresh responses</button>
      <FormResults data={data} page={data.page} setPage={refresh} onAnalyse={analyse} busy={busy} />
    </> : <section className={card + ' space-y-3 p-5'}>
      <h2 className="font-bold">Response collection</h2>
      <p className={muted}>{form.status === 'open' ? 'The shared link is accepting responses.' :
        form.status === 'closed' ? 'Reopen this form to collect responses using the same link.' : 'Publish this form to start collecting responses.'}</p>
      <button className={button} disabled={busy} onClick={form.status === 'open' ? () => save('closed') : showShare}>
        {form.status === 'open' ? 'Close responses' : form.status === 'closed' ? 'Reopen responses' : 'Publish form'}</button>
    </section>}
  </>;
}
