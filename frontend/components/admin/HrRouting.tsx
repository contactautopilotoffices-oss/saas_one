import { useEffect, useState } from 'react';
import { departmentKey, hrEvents, type HrRules } from '@/backend/lib/candidates/hr-routing';
import type { OrgPerson } from '@/backend/lib/candidates/org-workflow';
import { BTN_PRI, GLASS, H2 } from '../recruitment/workspace/hub-ui';

type Data = HrRules & { revision: number; hr: { id: string; name: string; role: string; designation?: string }[] };
export default function HrRouting({
  orgId,
  people,
  department,
  staff = false,
}: {
  orgId: string;
  people: OrgPerson[];
  department?: string | null;
  staff?: boolean;
}) {
  const [saved, save] = useState<Data>(),
    [draft, set] = useState<Data>(),
    [error, fail] = useState(''),
    [busy, wait] = useState(false);
  const [selected, choose] = useState('');
  const path = '/api/recruitment/hr-rules';
  useEffect(() => {
    const ctrl = new AbortController();
    fetch(path + '?orgId=' + encodeURIComponent(orgId), { signal: ctrl.signal })
      .then(async (res) => {
        const data = await res.json();
        if (!res.ok) throw Error(data.error);
        if (!ctrl.signal.aborted) {
          save(data);
          set(data);
        }
      })
      .catch((e) => {
        if (!ctrl.signal.aborted) fail(e.message);
      });
    return () => ctrl.abort();
  }, [orgId]);
  if (!draft)
    return (
      <p role="status" className="text-xs">
        {error || 'Loading HR rules…'}
      </p>
    );
  const employees = people.filter((p) => p.user_id && p.login_active);
  const departments = [...new Set(employees.flatMap((p) => (p.department ? [p.department] : [])))].sort();
  const dept = selected || (department && departments.includes(department) ? department : departments[0]),
    key = departmentKey(dept);
  const route = draft.routes[key] ?? { approvers: [], overrides: [] };
  const picker = (field: 'approvers' | 'overrides', label: string) => {
    const ids = route[field];
    function update(values: string[]) {
      set({ ...draft!, routes: { ...draft!.routes, [key]: { ...route, [field]: values } } });
    }
    return (
      <div className="space-y-2">
        <strong>{label}</strong>
        {ids.map((id) => (
          <button
            key={id}
            type="button"
            className="block rounded-lg bg-surface-elevated p-2"
            onClick={() => update(ids.filter((v) => v !== id))}
          >
            Remove {employees.find((p) => p.user_id === id)?.name ?? 'inactive employee'} ×
          </button>
        ))}
        <select
          className="w-full rounded-lg border border-border bg-surface p-2"
          aria-label={label}
          value=""
          onChange={(e) => update([...ids, e.target.value])}
        >
          <option disabled value="">
            Add employee
          </option>
          {employees
            .filter((p) => !ids.includes(p.user_id!))
            .map((p) => (
              <option key={p.id} value={p.user_id!}>
                {p.name} · {p.department}
              </option>
            ))}
        </select>
        <p className="text-text-secondary">
          {field === 'overrides'
            ? ids.length
              ? 'Only these people receive leadership updates.'
              : 'Uses the HOD and their reporting manager.'
            : ids.length
              ? 'All receive the request. Any one can approve.'
              : 'Uses the existing approval route.'}
        </p>
      </div>
    );
  };
  return (
    <section className={staff ? GLASS + ' p-5 space-y-4' : 'border-t border-border pt-4 space-y-3 text-xs'}>
      <fieldset disabled={busy} className="space-y-3 min-w-0">
        {staff ? (
          <>
            <h2 className={H2}>HR notifications</h2>
            <p className="text-sm">
              Turn off individual alerts across all channels. On follows the existing recipient and channel rules.
            </p>
            {!draft.hr.length && <p>No active HR users.</p>}
            <div className="grid gap-3 items-start lg:grid-cols-2">
              {draft.hr.map((u) => (
                <details key={u.id} className="border border-border rounded-xl p-3">
                  <summary className="cursor-pointer text-sm font-bold">
                    {u.name} · {[u.designation, u.role].filter(Boolean).join(' · ')} · {draft.muted[u.id]?.length || 0}{' '}
                    off
                  </summary>
                  {[
                    'Interviews',
                    'Hiring requests',
                    'Recruitment follow-ups',
                    'Offers & onboarding',
                    'Other alerts',
                    'HR tickets',
                  ].map((section, index) => {
                    const items = Object.entries(hrEvents).filter(
                      ([k]) =>
                        (k.startsWith('request_')
                          ? 1
                          : k.startsWith('followup_')
                            ? 2
                            : /^(offer|release|joining|contact|onboarding)/.test(k)
                              ? 3
                              : /^(scorecard|interview|leadership|rsvp)/.test(k)
                                ? 0
                                : k.startsWith('hr_ticket_')
                                  ? 5
                                  : 4) === index,
                    );
                    return (
                      <details key={section} open={index === 0} className="mt-3">
                        <summary className="cursor-pointer font-semibold text-xs text-text-secondary">
                          {section} · {items.length}
                        </summary>
                        {items.map(([k, label]) => {
                          const off = draft.muted[u.id] ?? [];
                          return (
                            <label
                              key={k}
                              className="flex justify-between items-center gap-3 border-t border-border py-2 text-sm capitalize"
                            >
                              {label}
                              <input
                                type="checkbox"
                                role="switch"
                                className="org-switch"
                                checked={!off.includes(k)}
                                onChange={(e) =>
                                  set({
                                    ...draft,
                                    muted: {
                                      ...draft.muted,
                                      [u.id]: e.target.checked ? off.filter((v) => v !== k) : [...off, k],
                                    },
                                  })
                                }
                              />
                            </label>
                          );
                        })}
                      </details>
                    );
                  })}
                </details>
              ))}
            </div>
          </>
        ) : (
          <>
            <label className="block font-bold">
              Department
              <select
                value={dept}
                className="block w-full mt-1 rounded-lg border border-border bg-surface p-2"
                onChange={(e) => choose(e.target.value)}
              >
                {departments.map((d) => (
                  <option key={d}>{d}</option>
                ))}
              </select>
            </label>
            {key && (
              <>
                {picker('approvers', 'Candidate approval · ' + dept)}
                {picker('overrides', 'Interview recipients · ' + dept)}
              </>
            )}
          </>
        )}
        {error && (
          <p role="alert" className="text-error">
            {error}
          </p>
        )}
        <button
          type="button"
          className={BTN_PRI}
          disabled={draft === saved}
          onClick={async () => {
            wait(true);
            fail('');
            try {
              const res = await fetch(path, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ orgId, revision: draft.revision, routes: draft.routes, muted: draft.muted }),
              });
              const data = await res.json();
              if (!res.ok) throw Error(data.error);
              save(data);
              set(data);
            } catch (e) {
              fail(e instanceof Error ? e.message : 'Could not save.');
            } finally {
              wait(false);
            }
          }}
        >
          {busy ? 'Saving…' : staff ? 'Save HR preferences' : 'Save department rules'}
        </button>
      </fieldset>
    </section>
  );
}
