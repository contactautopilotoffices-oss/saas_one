'use client';
import { useEffect, useState, type FormEvent } from 'react';
import { ArrowUpRight, Building2, FileText, Mail, Users } from 'lucide-react';
import { api } from '../candidates/api';
import { createClient } from '@/frontend/utils/supabase/client';
import { K_CARD, K_BTN, K_BTN_PRIMARY } from '../candidates/page-kit';
import { Dialog, INPUT, LABEL, Spinner } from '../candidates/ui';

type Job = {
  id: string;
  title: string;
  department: string | null;
  location: string | null;
  jd: string;
  open: boolean;
  agency: string;
  submissions: { id: string; name: string; stage: string; at: string }[];
};
type Account = { email: string; jobs: Job[] };
const endpoint = '/api/recruitment-vendor';
export default function VendorPortal() {
  const [account, setAccount] = useState<Account | null>(null),
    [loading, setLoading] = useState(true),
    [email, setEmail] = useState(''),
    [code, setCode] = useState(''),
    [sent, setSent] = useState(false);
  const [selected, setSelected] = useState(''),
    [version, refresh] = useState(0),
    [modal, setModal] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [notice, setNotice] = useState(''),
    [responseId, setResponseId] = useState('');
  useEffect(() => {
    const c = new AbortController();
    void api<Account>(endpoint, { signal: c.signal }).then((r) => {
      if (c.signal.aborted) return;
      setLoading(false);
      if (r.ok) {
        setAccount(r.data);
        setError('');
      } else if (r.status === 401) setAccount(null);
      else setError(r.error);
    });
    return () => c.abort();
  }, [version]);
  async function signIn(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      if (!sent) {
        const r = await api(endpoint + '/sign-in', { json: { email: email.trim() } });
        if (!r.ok) throw Error(r.error);
        setSent(true);
      } else {
        const { error } = await createClient().auth.verifyOtp({
          email: email.trim(),
          token: code.trim(),
          type: 'email',
        });
        if (error) throw Error('The code is invalid or expired. Request a new one.');
        refresh((n) => n + 1);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not sign in.');
    } finally {
      setBusy(false);
    }
  }
  const job = account?.jobs.find((j) => j.id === selected) ?? account?.jobs[0];
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!job || busy) return;
    const form = new FormData(e.currentTarget);
    form.set('job', job.id);
    form.set('id', responseId);
    setBusy(true);
    setError('');
    const r = await api(endpoint, { form });
    setBusy(false);
    if (!r.ok) {
      setError(r.error);
      return;
    }
    setModal(false);
    setNotice('Candidate submitted for ' + job.title + '.');
    refresh((n) => n + 1);
  }
  async function signOut() {
    const r = await createClient().auth.signOut({ scope: 'local' });
    if (r.error) {
      setError('Sign-out failed. Try again.');
      return;
    }
    setAccount(null);
    setSelected('');
    setCode('');
    setSent(false);
    setNotice('');
  }
  return (
    <main data-recruitment-workspace="" className="min-h-screen bg-background text-text-primary">
      <header className="border-b border-border bg-surface">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-5 py-4">
          <div className="flex flex-col items-start">
            <img
              src="/autopilot-logo-new.png"
              alt="Autopilot"
              className="h-auto w-32 object-contain dark:invert"
            />
            <span className="text-xs text-text-secondary">Recruitment partner portal</span>
          </div>
          {account && (
            <div className="flex items-center gap-3 text-xs">
              <span className="hidden sm:block">{account.email}</span>
              <button className={K_BTN} onClick={() => void signOut()}>
                Sign out
              </button>
            </div>
          )}
        </div>
      </header>
      <div className="mx-auto max-w-6xl space-y-5 px-4 py-7 sm:px-6">
        {loading ? (
          <Spinner />
        ) : !account ? (
          <section className={K_CARD + ' mx-auto mt-12 max-w-md space-y-4 p-7'}>
            <Mail size={30} className="text-teal-600" />
            <h1 className="text-2xl font-bold">Vendor sign-in</h1>
            <p className="text-sm text-text-secondary">
              {sent
                ? 'If this email has a shared role, a sign-in code has been sent.'
                : 'Use the email address HR invited to view roles and submit candidates.'}
            </p>
            <form className="space-y-4" onSubmit={signIn}>
              <label className={LABEL + ' block'}>
                Invited email
                <input
                  className={INPUT + ' mt-1 w-full'}
                  type="email"
                  required
                  autoComplete="email"
                  value={email}
                  readOnly={sent}
                  onChange={(e) => setEmail(e.target.value)}
                />
              </label>
              {sent && (
                <label className={LABEL + ' block'}>
                  Email code
                  <input
                    required
                    autoComplete="one-time-code"
                    inputMode="numeric"
                    className={INPUT + ' mt-1 w-full'}
                    value={code}
                    onChange={(e) => setCode(e.target.value)}
                  />
                </label>
              )}
              <button disabled={busy} className={K_BTN_PRIMARY}>
                {busy ? 'Please wait…' : sent ? 'Sign in' : 'Send sign-in code'}
              </button>
              {sent && (
                <button
                  type="button"
                  className={K_BTN}
                  onClick={() => {
                    setSent(false);
                    setCode('');
                  }}
                >
                  Request another code
                </button>
              )}
            </form>
          </section>
        ) : (
          <>
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <p className="flex items-center gap-2 text-sm font-semibold text-primary">
                  <Building2 size={16} />
                  {job?.agency ?? account.email}
                </p>
                <h1 className="mt-1 text-3xl font-bold">Shared roles</h1>
              </div>
              <button className={K_BTN} onClick={() => refresh((n) => n + 1)}>
                Refresh
              </button>
            </div>
            {!job ? (
              <p className={K_CARD + ' p-6'}>No roles are shared with this email address.</p>
            ) : (
              <div className="grid gap-5 md:grid-cols-[minmax(200px,0.8fr)_2fr]">
                <nav aria-label="Shared roles" className={K_CARD + ' self-start p-3'}>
                  {account.jobs.map((j) => (
                    <button
                      key={j.id}
                      onClick={() => {
                        setSelected(j.id);
                        setNotice('');
                      }}
                      aria-current={j.id === job.id ? 'page' : undefined}
                      className={
                        'mb-1 block w-full rounded-xl border p-3 text-left ' +
                        (j.id === job.id
                          ? 'border-primary/40 bg-primary/10'
                          : 'border-transparent hover:bg-muted')
                      }
                    >
                      <strong className="block">{j.title}</strong>
                      <span className="text-xs text-text-secondary">
                        {[j.location, j.department].filter(Boolean).join(' · ')}
                      </span>
                    </button>
                  ))}
                </nav>
                <div className="min-w-0 space-y-4">
                  <section className="recruitment-hero rounded-2xl border border-primary/30 p-5 sm:p-7">
                    <p className="text-xs font-semibold text-primary">
                      {job.open ? 'Open for submissions' : 'Closed for submissions'}
                    </p>
                    <h2 className="mt-2 text-2xl font-bold">{job.title}</h2>
                    <p className="mt-1 text-sm text-text-secondary">
                      {[job.location, job.department].filter(Boolean).join(' · ')}
                    </p>
                    <h3 className="mb-2 mt-6 flex items-center gap-2 text-sm font-bold">
                      <FileText size={16} />
                      Job description
                    </h3>
                    <p className="whitespace-pre-wrap break-words text-sm leading-6">{job.jd}</p>
                    {job.open && (
                      <button
                        className={K_BTN_PRIMARY + ' mt-5'}
                        onClick={() => {
                          setResponseId(crypto.randomUUID());
                          setModal(true);
                          setError('');
                        }}
                      >
                        Submit candidate <ArrowUpRight size={16} />
                      </button>
                    )}
                  </section>
                  <section className={K_CARD + ' p-5'}>
                    <h3 className="flex items-center gap-2 font-bold">
                      <Users size={18} />
                      My submissions <span className="text-sm text-primary">{job.submissions.length}</span>
                    </h3>
                    <ul className="mt-3 divide-y divide-border">
                      {job.submissions.map((s) => (
                        <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
                          <span>
                            <strong className="block text-sm">{s.name}</strong>
                            <small className="text-text-secondary">
                              Submitted{' '}
                              {new Date(s.at).toLocaleDateString('en-IN', {
                                day: 'numeric',
                                month: 'short',
                                year: 'numeric',
                              })}
                            </small>
                          </span>
                          <span className="rounded-full bg-teal-600/10 px-3 py-1 text-xs font-semibold text-primary">
                            {s.stage}
                          </span>
                        </li>
                      ))}
                    </ul>
                    {!job.submissions.length && (
                      <p className="mt-3 text-sm text-text-secondary">
                        Your submitted candidates will appear here.
                      </p>
                    )}
                  </section>
                </div>
              </div>
            )}
          </>
        )}
        {error && !modal && (
          <p role="alert" className="text-error">
            {error}
          </p>
        )}
        {notice && <p role="status">{notice}</p>}
        {modal && job && (
          <Dialog
            open
            onClose={() => {
              if (!busy) setModal(false);
            }}
            title="Submit candidate"
            description={job.title}
            labelId="vendor-submit"
          >
            <form onSubmit={submit} className="space-y-3">
              <label className={LABEL + ' block'}>
                Candidate name
                <input name="name" required maxLength={120} className={INPUT + ' w-full'} />
              </label>
              <label className={LABEL + ' block'}>
                Candidate email
                <input name="email" required type="email" maxLength={250} className={INPUT + ' w-full'} />
              </label>
              <label className={LABEL + ' block'}>
                Mobile number (optional)
                <input name="phone" type="tel" className={INPUT + ' w-full'} />
              </label>
              <label className={LABEL + ' block'}>
                Résumé (PDF or DOCX, up to 4 MB)
                <input required name="resume" type="file" accept=".pdf,.docx" className={INPUT + ' w-full'} />
              </label>
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" required name="consent" value="true" />I have the candidate’s
                permission to share these details and résumé for this role.
              </label>
              {error && (
                <p role="alert" className="text-error">
                  {error}
                </p>
              )}
              <button disabled={busy} className={K_BTN_PRIMARY}>
                {busy ? 'Submitting…' : 'Submit candidate'}
              </button>
            </form>
          </Dialog>
        )}
      </div>
    </main>
  );
}
