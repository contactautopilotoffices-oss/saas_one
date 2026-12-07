'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api } from '../candidates/api';
import { K_BTN, K_BTN_PRIMARY } from '../candidates/page-kit';
import { Dialog, INPUT, LABEL } from '../candidates/ui';

function candidate(file: File | null) {
  return { id: crypto.randomUUID(), file, name: '', email: '', phone: '', submitted: false, unconfirmed: false, error: '' };
}
type Candidate = ReturnType<typeof candidate>;

export default function VendorSubmissionDialog({ jobId, title, bulk, onClose }: {
  jobId: string; title: string; bulk: boolean; onClose: (submitted: number) => void;
}) {
  const [rows, setRows] = useState<Candidate[]>(() => bulk ? [] : [candidate(null)]);
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  const submitted = rows.filter(row => row.submitted).length;

  function update(id: string, values: Partial<Candidate>) {
    setRows(current => current.map(row => row.id === id ? { ...row, ...values } : row));
  }

  function addFiles(files: FileList | null) {
    const added: Candidate[] = [];
    const skipped: string[] = [];
    for (const file of Array.from(files ?? [])) {
      if (/\.(pdf|docx)$/i.test(file.name) && file.size > 0 && file.size <= 4 * 1024 * 1024) added.push(candidate(file));
      else skipped.push(file.name);
    }
    setRows(current => [...current, ...added]);
    setConsent(false);
    setMessage(skipped.length ? 'Choose a non-empty PDF or DOCX up to 4 MB. Skipped: ' + skipped.join(', ') : '');
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (active.current || !consent || !rows.length) return;
    if (new Set(rows.map(row => row.email.trim().toLowerCase())).size !== rows.length) {
      setMessage('Use a different candidate email for each résumé.');
      return;
    }
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setMessage('');
    let count = submitted;
    try {
      for (const row of rows) {
        if (row.submitted || !row.file) continue;
        const form = new FormData();
        form.set('job', jobId);
        form.set('id', row.id);
        form.set('resume', row.file);
        form.set('name', row.name.trim());
        form.set('email', row.email.trim());
        form.set('phone', row.phone.trim());
        form.set('consent', 'true');
        const send = () => api('/api/recruitment-vendor', { form, signal: controller.signal, timeoutMs: 90_000 });
        let result = await send();
        if (bulk && result.status === 429 && !controller.signal.aborted) {
          setMessage('Upload paused. It will resume in one minute.');
          await new Promise(resolve => setTimeout(resolve, 60_000));
          if (controller.signal.aborted) return;
          setMessage('');
          result = await send();
        }
        if (controller.signal.aborted) return;
        if (!result.ok) {
          // An interrupted response can follow a saved submission. Retry the same details with the same ID.
          update(row.id, {
            error: result.noAccess ? 'Sign-in or access to this position is no longer valid.' : result.error,
            unconfirmed: row.unconfirmed || result.status === 0 || result.status === 409 || result.status >= 500,
          });
          if (result.noAccess || result.status === 429) break;
        } else {
          update(row.id, { submitted: true, unconfirmed: false, error: '' });
          count++;
        }
      }
      if (count === rows.length) onClose(count);
    } finally {
      active.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return (
    <Dialog open title={bulk ? 'Bulk upload résumés' : 'Submit candidate'} description={title}
      labelId="vendor-submit" size={bulk ? 'lg' : 'md'} onClose={() => { if (!busy) onClose(submitted); }}>
      <form onSubmit={submit} className="space-y-4">
        {bulk && <label className={LABEL + ' block'}>
          Choose résumés (PDF or DOCX, up to 4 MB each)
          <input type="file" multiple accept=".pdf,.docx" disabled={busy} className={INPUT + ' w-full'}
            onChange={e => { addFiles(e.target.files); e.target.value = ''; }} />
        </label>}
        {rows.map(row => (
          <fieldset key={row.id} disabled={busy || row.submitted || row.unconfirmed}
            className={bulk ? 'min-w-0 space-y-2 rounded-xl border border-border p-3' : 'min-w-0 space-y-3'}>
            {bulk && <legend className="max-w-full break-words px-1 text-sm font-semibold">{row.file?.name}</legend>}
            <label className={LABEL + ' block'}>Candidate name
              <input name="name" required maxLength={120} className={INPUT + ' w-full'}
                value={row.name} onChange={e => update(row.id, { name: e.target.value })} />
            </label>
            <label className={LABEL + ' block'}>Candidate email
              <input name="email" required type="email" maxLength={250} className={INPUT + ' w-full'}
                value={row.email} onChange={e => update(row.id, { email: e.target.value })} />
            </label>
            <label className={LABEL + ' block'}>Mobile number (optional)
              <input name="phone" type="tel" className={INPUT + ' w-full'}
                value={row.phone} onChange={e => update(row.id, { phone: e.target.value })} />
            </label>
            {!bulk && <label className={LABEL + ' block'}>Résumé (PDF or DOCX, up to 4 MB)
              <input name="resume" required type="file" accept=".pdf,.docx" className={INPUT + ' w-full'}
                onChange={e => update(row.id, { file: e.target.files?.[0] ?? null })} />
            </label>}
            {row.error && <p role="alert" className="text-error">{row.error}</p>}
            {row.unconfirmed && <p className="text-sm">Retry to confirm this submission using the same details.</p>}
            {row.submitted ? <p className="text-sm">Submitted</p> : bulk && <button type="button" className={K_BTN}
              onClick={() => setRows(current => current.filter(item => item.id !== row.id))}>Remove</button>}
          </fieldset>
        ))}
        <label className="flex items-start gap-2 text-sm">
          <input name="consent" value="true" type="checkbox" required checked={consent}
            disabled={busy} onChange={e => setConsent(e.target.checked)} />
          {bulk ? 'I have permission from each candidate to share their details and résumé for this role.'
            : 'I have the candidate’s permission to share these details and résumé for this role.'}
        </label>
        {message && <p role="status" className="break-words text-sm">{message}</p>}
        {bulk && rows.length > 0 && <p role="status" className="text-sm">{submitted} of {rows.length} submitted</p>}
        <button disabled={busy || rows.length === submitted} className={K_BTN_PRIMARY}>
          {busy ? 'Submitting…' : !bulk ? 'Submit candidate' : submitted ? 'Submit remaining résumés' : 'Submit résumés'}
        </button>
      </form>
    </Dialog>
  );
}
