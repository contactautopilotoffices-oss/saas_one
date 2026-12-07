'use client';
import { useEffect, useState } from 'react';
import { api, qs } from './api';
import { BTN_PRIMARY, BTN_SECONDARY, INPUT, LABEL, WELL } from './ui';
type Grant = { id: string; agency: string; email: string; active: boolean; shared_jd: string };
export function CopyVendorLoginLink({ onMessage }: { onMessage: (message: string) => void }) {
  async function copy() {
    const link = location.origin + '/recruitment-vendor';
    try {
      await navigator.clipboard.writeText(link);
      onMessage('Portal link copied.');
    } catch {
      onMessage(link);
    }
  }
  return <button type="button" className={BTN_SECONDARY} onClick={copy}>Copy vendor login link</button>;
}

export default function VendorJobAccess({
  orgId,
  id,
  canShare,
}: {
  orgId: string;
  id: string;
  canShare: boolean;
}) {
  const endpoint = '/api/candidates/positions/' + id + '/vendors';
  const [rows, setRows] = useState<Grant[]>([]),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState(''),
    [reload, refresh] = useState(0);
  const [agency, setAgency] = useState(''),
    [email, setEmail] = useState(''),
    [jd, setJd] = useState('');
  useEffect(() => {
    const c = new AbortController();
    void api<Grant[]>(endpoint + qs({ orgId }), { signal: c.signal }).then((r) => {
      if (!c.signal.aborted) {
        if (r.ok) setRows(r.data);
        else setMessage(r.error);
      }
    });
    return () => c.abort();
  }, [endpoint, orgId, reload]);
  async function save(change: object) {
    setBusy(true);
    const r = await api(endpoint, { json: { orgId, ...change } });
    setBusy(false);
    if (!r.ok) {
      setMessage(r.error);
      return;
    }
    setMessage('Vendor access saved.');
    setAgency('');
    setEmail('');
    setJd('');
    refresh((n) => n + 1);
  }
  return (
    <section className={WELL + ' space-y-3 p-4'}>
      <h3 className="font-semibold">Recruitment vendor access</h3>
      <p className="text-sm text-text-secondary">
        Share a vendor-facing JD for this role. Omit compensation and internal notes. Send the portal link to
        the invited email address.
      </p>
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          void save({ action: 'share', agency, email, jd });
        }}
      >
        <fieldset disabled={!canShare || busy} className="space-y-3">
          <div className="grid gap-2 sm:grid-cols-2">
            <label className={LABEL}>
              Agency
              <input
                required
                maxLength={120}
                className={INPUT + ' w-full'}
                value={agency}
                onChange={(e) => setAgency(e.target.value)}
              />
            </label>
            <label className={LABEL}>
              Vendor email
              <input
                required
                type="email"
                maxLength={250}
                className={INPUT + ' w-full'}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </label>
          </div>
          <label className={LABEL + ' block'}>
            Job description visible to vendor
            <textarea
              required
              rows={3}
              maxLength={20000}
              className={INPUT + ' w-full'}
              value={jd}
              onChange={(e) => setJd(e.target.value)}
            />
          </label>
          <button className={BTN_PRIMARY}>Save vendor access</button>
        </fieldset>
      </form>
      <CopyVendorLoginLink onMessage={setMessage} />
      <ul>
        {rows.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center gap-2 border-t border-border py-2 text-sm">
            <span className="mr-auto">
              <strong>{r.agency}</strong> · {r.email} · {r.active ? 'Shared' : 'Revoked'}
            </span>
            <button
              disabled={busy || !canShare}
              className={BTN_SECONDARY}
              onClick={() => {
                setAgency(r.agency);
                setEmail(r.email);
                setJd(r.shared_jd);
              }}
            >
              Edit
            </button>
            {r.active && (
              <button
                disabled={busy}
                className={BTN_SECONDARY}
                onClick={() => void save({ action: 'revoke', grantId: r.id })}
              >
                Revoke
              </button>
            )}
          </li>
        ))}
      </ul>
      {message && (
        <p role="status" className="text-sm">
          {message}
        </p>
      )}
    </section>
  );
}
