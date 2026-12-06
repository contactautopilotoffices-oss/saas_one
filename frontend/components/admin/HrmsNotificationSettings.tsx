'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  allowsChannel, defaultDisabled,
  deliveryChannels,
  notificationEvents,
  type DisabledNotifications,
} from '@/backend/lib/candidates/hrms-notifications';
import { BTN, BTN_PRI, GLASS, H2 } from '../recruitment/workspace/hub-ui';

const labels = { app: 'In-app', email: 'Email', whatsapp: 'WhatsApp' };
const groups = [...new Set(notificationEvents.map((e) => e.group))];
type Snapshot = { settings: DisabledNotifications; version: number };

export default function HrmsNotificationSettings({ orgId }: { orgId: string }) {
  const [group, setGroup] = useState(groups[0]),
    [query, setQuery] = useState('');
  const [saved, setSaved] = useState<Snapshot>(),
    [draft, setDraft] = useState<DisabledNotifications>({});
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const load = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const res = await fetch('/api/recruitment/notification-settings?orgId=' + encodeURIComponent(orgId), {
          signal,
          cache: 'no-store',
        });
        const data = await res.json();
        if (!res.ok) throw Error(data.error || 'Could not load notification settings.');
        if (!signal?.aborted) {
          setSaved(data);
          setDraft(data.settings);
          setError('');
        }
      } catch (e) {
        if (!signal?.aborted) setError(e instanceof Error ? e.message : 'Could not load settings.');
      }
    },
    [orgId],
  );
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);
  const dirty = notificationEvents.some((e) =>
    e.channels.some((c) => allowsChannel(draft, e.key, c) !== allowsChannel(saved?.settings, e.key, c)),
  );
  const visible = notificationEvents.filter((e) =>
    query.trim()
      ? (e.group + ' ' + e.label).toLowerCase().includes(query.trim().toLowerCase())
      : e.group === group,
  );
  async function save() {
    if (!saved || !dirty || busy) return;
    setBusy(true);
    setError('');
    try {
      const res = await fetch('/api/recruitment/notification-settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ orgId, version: saved.version, settings: draft }),
      });
      const data = await res.json();
      if (!res.ok) throw Error(data.error || 'Could not save settings.');
      setSaved(data);
      setDraft(data.settings);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save settings.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className={GLASS + ' space-y-4 p-5'} aria-label="HRMS notification channels">
      <h3 className={H2}>HRMS notification channels</h3>
      <p className="text-sm text-text-secondary">
        Choose how each event can reach people. Hiring requests also follow the recipient rules above.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        {groups.map((g) => (
          <button
            type="button"
            key={g}
            aria-pressed={!query && group === g}
            className={!query && group === g ? BTN_PRI : BTN}
            onClick={() => {
              setGroup(g);
              setQuery('');
            }}
          >
            {g}
          </button>
        ))}
        <input
          aria-label="Find notification event"
          placeholder="Find an event…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          className="rounded-xl border border-border bg-surface px-3 py-2 text-sm"
        />
      </div>
      {error && (
        <div role="alert">
          {error}{' '}
          <button
            type="button"
            className={BTN}
            onClick={() => {
              if (!dirty || window.confirm('Discard changes and reload?')) void load();
            }}
          >
            Reload
          </button>
        </div>
      )}
      {saved ? (
        <div className="max-h-96 overflow-auto">
          <table className="w-full text-sm">
            <thead className="sticky top-0 bg-surface">
              <tr>
                <th className="p-2 text-left">Event</th>
                {deliveryChannels.map((c) => (
                  <th key={c}>{labels[c]}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {visible.map((e) => (
                <tr key={e.key} className="border-t border-border">
                  <th scope="row" className="p-2 text-left font-medium first-letter:uppercase">
                    {e.label}
                  </th>
                  {deliveryChannels.map((c) => (
                    <td key={c} className="p-2 text-center">
                      {e.channels.includes(c) ? (
                        <button
                          type="button"
                          role="switch"
                          aria-label={e.label + ' ' + labels[c]}
                          aria-checked={allowsChannel(draft, e.key, c)}
                          disabled={busy}
                          className={
                            'inline-flex w-9 items-center rounded-full p-0.5 transition-colors focus-visible:outline-primary ' +
                            (allowsChannel(draft, e.key, c)
                              ? 'justify-end bg-primary'
                              : 'justify-start bg-slate-400')
                          }
                          onClick={() =>
                            setDraft((old) => {
                              const next = { ...old };
                              const off = old[e.key] ?? [...defaultDisabled(e.key)];
                              next[e.key] = off.includes(c) ? off.filter((k) => k !== c) : [...off, c];
                              if (!next[e.key].length && !defaultDisabled(e.key).length) delete next[e.key];
                              return next;
                            })
                          }
                        >
                          <span className="h-4 w-4 rounded-full bg-white" />
                        </button>
                      ) : (
                        '—'
                      )}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          {!visible.length && <p className="p-3">No matching events.</p>}
        </div>
      ) : (
        !error && <p>Loading channels…</p>
      )}
      <div className="flex items-center justify-end gap-2">
        <span role="status" className="mr-auto text-sm">
          {saved && (dirty ? 'Unsaved channel changes' : 'Channel settings saved')}
        </span>
        <button
          type="button"
          className={BTN}
          disabled={!dirty || busy}
          onClick={() => saved && setDraft(saved.settings)}
        >
          Discard
        </button>
        <button type="button" className={BTN_PRI} disabled={!dirty || busy} onClick={save}>
          {busy ? 'Saving…' : 'Save channels'}
        </button>
      </div>
    </section>
  );
}
