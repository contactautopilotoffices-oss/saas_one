'use client';

import { useCallback, useDeferredValue, useEffect, useMemo, useState } from 'react';
import {
  BadgeCheck,
  Bell,
  BriefcaseBusiness,
  Building2,
  Check,
  ChevronRight,
  Crown,
  GitFork,
  Mail,
  MessageCircle,
  Send,
  UserRound,
  Loader2,
  Network,
  RotateCcw,
  Save,
  Search,
  Users,
} from 'lucide-react';
import {
  channels,
  defaultRules,
  events,
  keys,
  recipients,
  type Audience,
  type Channel,
  type OrgEdit,
  type OrgSnapshot,
  type Stage,
} from '@/backend/lib/candidates/org-workflow';
import RequisitionFormSettings from './RequisitionFormSettings';
import HrmsNotificationSettings from './HrmsNotificationSettings';
import HrRouting from './HrRouting';
import OrganisationMap from './OrganisationMap';
import { BTN, BTN_PRI, GLASS, H2, TONE, initials, stageFill } from '../recruitment/workspace/hub-ui';

const roleStyles = {
  director: [Crown, TONE.v],
  hr: [Users, TONE.b],
  manager: [GitFork, TONE.p],
  hod: [Building2, TONE.a],
  requester: [UserRound, TONE.o],
  approver: [BadgeCheck, TONE.g],
} as const;
const channelStyles = {
  app: [Bell, TONE.b, '#087f9c'],
  whatsapp: [MessageCircle, TONE.g, '#15803d'],
  email: [Mail, TONE.v, '#7553c8'],
} as const;

const field =
  'w-full rounded-xl border border-border bg-surface px-3 py-2 text-sm text-text-primary focus-visible:outline-primary';
const button =
  'rounded-lg px-3 py-2 text-sm font-medium transition-colors motion-reduce:transition-none disabled:opacity-45';
const modes = ['Constellation', 'Teams', 'Reporting tree'] as const;
const deptKey = (s: string | null) => s?.trim().toLowerCase() ?? '';

export default function HrWorkflowSettings({
  orgId,
  approvalSettings,
  otherSettings,
}: {
  orgId: string;
  approvalSettings: React.ReactNode;
  otherSettings: React.ReactNode;
}) {
  const [tab, setTab] = useState<'Organisation' | 'Notifications' | 'HR notifications' | 'Form settings'>('Organisation');
  const [openedForm,setOpenedForm] = useState(false);
  const [showOther, setShowOther] = useState(false),
    [openedNotifications, setOpenedNotifications] = useState(false);
  const [mode, setMode] = useState<(typeof modes)[number]>('Constellation');
  const [saved, setSaved] = useState<OrgSnapshot | null>(null);
  const [edits, setEdits] = useState<Record<string, OrgEdit>>({});
  const [hrReviewers, setHrReviewers] = useState<string[]>([]);
  const [heads, setHeads] = useState<OrgSnapshot['heads']>([]);
  const [rules, setRules] = useState(defaultRules);
  const [stage, setStage] = useState<Stage>('raised');
  const [selected, select] = useState<string | null>(null);
  const [query, setQuery] = useState(''),
    [department, setDepartment] = useState(''),
    [allowedOnly, setAllowedOnly] = useState(false);
  const [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [conflict, setConflict] = useState(false),
    [retry, setRetry] = useState(0);
  const search = useDeferredValue(query.trim().toLowerCase());
  const restore = useCallback((data: OrgSnapshot) => {
    setSaved(data);
    setEdits({});
    setHeads(data.heads);
    setHrReviewers(data.hrReviewerIds ?? []);
    setRules(data.rules ?? defaultRules());
    setError('');
    setConflict(false);
  }, []);
  useEffect(() => {
    const ctrl = new AbortController();
    fetch('/api/recruitment/org-workflow?orgId=' + encodeURIComponent(orgId), {
      signal: ctrl.signal,
      cache: 'no-store',
    })
      .then(async (res) => {
        const data = await res.json();
        if (!res.ok) throw Error(data.error || 'Could not load HR Configs.');
        if (!ctrl.signal.aborted) restore(data);
      })
      .catch((err) => {
        if (!ctrl.signal.aborted) setError(err.message);
      });
    return () => ctrl.abort();
  }, [orgId, retry, restore]);
  const people = useMemo(
    () =>
      saved?.people.map((p) =>
        edits[p.id]?.managerId !== undefined ? { ...p, manager_id: edits[p.id].managerId ?? null } : p,
      ) ?? [],
    [saved, edits],
  );
  const byId = useMemo(() => new Map(people.map((p) => [p.id, p])), [people]);
  const grants = useMemo(() => {
    const ids = new Set(saved?.grants);
    for (const p of people)
      if (p.user_id && edits[p.id]?.canRaise !== undefined) {
        if (edits[p.id].canRaise) ids.add(p.user_id);
        else ids.delete(p.user_id);
      }
    return ids;
  }, [saved, edits, people]);
  const departments = useMemo(
    () => [...new Set(people.map((p) => p.department).filter((d): d is string => !!d))].sort(),
    [people],
  );
  const allowedCount = useMemo(
    () => people.filter((p) => p.login_active && p.user_id && grants.has(p.user_id)).length,
    [people, grants],
  );
  const visible = useMemo(
    () =>
      people.filter(
        (p) =>
          (!department || p.department === department) &&
          (!allowedOnly || (!!p.user_id && grants.has(p.user_id))) &&
          (!search || [p.name, p.code, p.designation, p.department].join(' ').toLowerCase().includes(search)),
      ),
    [people, department, allowedOnly, grants, search],
  );
  const current = byId.get(selected ?? '') ?? visible[0];
  const [profileColor, profileInk] = stageFill(Math.max(0, departments.indexOf(current?.department ?? '')));
  const managers = useMemo(() => {
    if (!current) return [];
    const children = new Map<string, string[]>(),
      blocked = new Set<string>();
    for (const p of people)
      if (p.manager_id) {
        const group = children.get(p.manager_id) ?? [];
        group.push(p.id);
        children.set(p.manager_id, group);
      }
    const stack = [current.id];
    while (stack.length) {
      const id = stack.pop()!;
      if (blocked.has(id)) continue;
      blocked.add(id);
      stack.push(...(children.get(id) ?? []));
    }
    return people.filter((p) => !blocked.has(p.id));
  }, [current, people]);
  const reviewerPeople = useMemo(() => {
    const ids = new Set(hrReviewers);
    return people.filter((p) => p.user_id && ids.has(p.user_id));
  }, [people, hrReviewers]);
  const reviewersChanged =
    hrReviewers.length !== (saved?.hrReviewerIds?.length ?? 0) ||
    hrReviewers.some((id) => !saved?.hrReviewerIds?.includes(id));
  const orgEdits = Object.values(edits);
  const headsChanged = JSON.stringify(heads) !== JSON.stringify(saved?.heads ?? []);
  const rulesChanged = JSON.stringify(rules) !== JSON.stringify(saved?.rules ?? defaultRules());
  const dirty = orgEdits.length + (headsChanged ? 1 : 0) + (rulesChanged ? 1 : 0) + (reviewersChanged ? 1 : 0);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
  function editPerson(part: Partial<OrgEdit>) {
    if (!current || !saved) return;
    const base = saved.people.find((p) => p.id === current.id)!;
    setEdits((prev) => {
      const next = { ...prev },
        row = { ...next[current.id], id: current.id, ...part };
      if (row.managerId === base.manager_id) delete row.managerId;
      if (row.canRaise === saved.grants.includes(base.user_id ?? '')) delete row.canRaise;
      if (row.managerId === undefined && row.canRaise === undefined) delete next[current.id];
      else next[current.id] = row;
      return next;
    });
  }
  function toggle(role: Audience, channel: Channel) {
    const old = rules[stage][role];
    const values = old.includes(channel) ? old.filter((c) => c !== channel) : [...old, channel];
    if (role === 'director' && !values.length) return;
    setRules({ ...rules, [stage]: { ...rules[stage], [role]: keys(channels).filter((c) => values.includes(c)) } });
  }
  async function save() {
    if (!saved || busy || !dirty) return;
    setBusy(true);
    setError('');
    try {
      const res = await fetch('/api/recruitment/org-workflow', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          orgId,
          revision: saved.revision,
          changes: {
            ...(orgEdits.length ? { people: orgEdits } : {}),
            ...(headsChanged ? { heads } : {}),
            ...(reviewersChanged ? { hrReviewerIds: hrReviewers } : {}),
            ...(rulesChanged ? { rules } : {}),
          },
        }),
      });
      const result = await res.json();
      if (!res.ok) {
        setConflict(res.status === 409);
        throw Error(result.error || 'Could not save changes.');
      }
      restore(result);
      window.dispatchEvent(new Event('hiring-permissions-changed'));
      try {
        localStorage.setItem('hiring-permissions-changed', Date.now().toString());
      } catch {
        /* Private browsing may disable storage. */
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save changes.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <div
      data-hr-workflow=""
      className="mx-auto w-full max-w-[1460px] space-y-4 rounded-[22px] bg-background p-3 text-text-primary sm:p-5"
    >
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-display text-[28px] font-bold tracking-tight">HR Configs</h1>
        <div className="inline-flex max-w-full flex-wrap gap-1 rounded-xl border border-border bg-surface-elevated p-1">
          {(['Organisation', 'Notifications', 'HR notifications', 'Form settings'] as const).map((t) => {
            const Icon = t === 'Organisation' ? Network : t.toLowerCase().includes('notifications') ? Bell : BriefcaseBusiness;
            return (
              <button
                key={t}
                type="button"
                aria-pressed={tab === t}
                onClick={() => {
                  setTab(t);
                  if (t === 'Form settings') setOpenedForm(true);
                  if (t === 'Notifications') setOpenedNotifications(true);
                }}
                className={
                  button +
                  ' flex items-center gap-2 ' +
                  (tab === t
                    ? 'bg-surface text-primary-dark shadow-sm'
                    : 'text-text-secondary hover:text-text-primary')
                }
              >
                <Icon size={16} />
                {t}
              </button>
            );
          })}
        </div>
      </header>
      {error && (
        <div role="alert" className="rounded-xl border border-rose-300 bg-rose-50 p-3 text-sm text-rose-900">
          {error}{' '}
          {(!saved || conflict) && (
            <button
              className="underline"
              onClick={() => {
                if (!dirty || window.confirm('Discard your draft and reload the saved changes?'))
                  setRetry((r) => r + 1);
              }}
            >
              Reload settings
            </button>
          )}
        </div>
      )}
      {tab !== 'Form settings' && !saved && !error && (
        <div role="status" className="flex min-h-56 items-center justify-center gap-2 text-sm">
          <Loader2 className="animate-spin motion-reduce:animate-none" size={16} />
          Loading organisation
        </div>
      )}
      {openedForm && <div hidden={tab !== 'Form settings'}><RequisitionFormSettings key={orgId} orgId={orgId} /></div>}
      {saved && tab === 'HR notifications' && <HrRouting key={orgId} orgId={orgId} people={people} staff/>}
      {saved && tab !== 'Form settings' && tab !== 'HR notifications' && (
        <>
          <fieldset disabled={busy} className="min-w-0">
            {tab === 'Organisation' && (
              <div className="mb-4 grid grid-cols-2 gap-2 sm:gap-3 lg:grid-cols-4">
                {(
                  [
                    [Users, 'Employees', people.length, 1],
                    [Building2, 'Departments', departments.length, 2],
                    [BriefcaseBusiness, 'Can raise requests', allowedCount, 5],
                    [BadgeCheck, 'HR approvers', hrReviewers.length, 3],
                  ] as const
                ).map(([Icon, label, value, index]) => {
                  const [fill, ink] = stageFill(index);
                  return (
                    <div
                      key={label}
                      className={GLASS + ' flex min-w-0 flex-wrap items-center gap-2 p-3 sm:gap-4 sm:p-4'}
                      style={{
                        backgroundImage: 'linear-gradient(110deg, ' + fill + '23, ' + fill + '0a 75%)',
                        borderColor: fill + '40',
                      }}
                    >
                      <span
                        className="grid size-9 shrink-0 place-items-center rounded-xl sm:size-12"
                        style={{ background: fill, color: ink }}
                      >
                        <Icon size={21} />
                      </span>
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-text-secondary sm:text-sm">{label}</div>
                        <strong className="font-display text-2xl leading-tight tracking-tight tabular-nums sm:text-3xl">
                          {value}
                        </strong>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
            {tab === 'Organisation' ? (
              <section className={GLASS + ' overflow-hidden'}>
                <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border p-4 sm:p-5">
                  <div>
                    <h2 className={H2 + ' flex items-center gap-2.5'}>
                      <span className={'grid size-9 place-items-center rounded-xl ' + TONE.b}>
                        <Network size={19} />
                      </span>
                      Company organisation
                    </h2>
                  </div>
                  <div className="flex max-w-full flex-wrap rounded-lg bg-surface-elevated p-1">
                    {modes.map((m) => (
                      <button
                        type="button"
                        key={m}
                        aria-pressed={mode === m}
                        onClick={() => setMode(m)}
                        className={
                          'rounded-md px-2.5 py-1.5 text-xs font-semibold ' +
                          (m === mode ? 'bg-surface text-primary shadow-sm' : 'text-text-secondary')
                        }
                      >
                        {m}
                      </button>
                    ))}
                  </div>
                </header>
                <div className="grid gap-2 border-b border-border px-4 py-3 sm:grid-cols-[minmax(160px,1fr)_minmax(150px,220px)_auto]">
                  <label className="relative">
                    <Search size={15} className="absolute left-3 top-3 text-text-tertiary" />
                    <input
                      aria-label="Search employees"
                      className={field + ' pl-9'}
                      placeholder="Search name, role or employee code"
                      value={query}
                      onChange={(e) => {
                        setQuery(e.target.value);
                        select(null);
                      }}
                    />
                  </label>
                  <select
                    aria-label="Filter by department"
                    className={field}
                    value={department}
                    onChange={(e) => {
                      setDepartment(e.target.value);
                      select(null);
                    }}
                  >
                    <option value="">All departments</option>
                    {departments.map((d) => (
                      <option key={d}>{d}</option>
                    ))}
                  </select>
                  <label className="flex items-center gap-2 text-xs font-medium">
                    <input
                      type="checkbox"
                      checked={allowedOnly}
                      onChange={(e) => {
                        setAllowedOnly(e.target.checked);
                        select(null);
                      }}
                    />
                    Can raise requests
                  </label>
                </div>
                <div className="grid lg:grid-cols-[minmax(0,1fr)_278px]">
                  <div className="org-map-canvas min-w-0">
                    <OrganisationMap
                      departments={departments}
                      people={visible}
                      grants={grants}
                      selected={current?.id ?? null}
                      mode={mode}
                      onSelect={select}
                    />
                  </div>
                  <aside className="space-y-5 border-t border-border p-5 lg:border-l lg:border-t-0">
                    {current ? (
                      <>
                        <div
                          className="rounded-2xl p-3.5"
                          style={{ background: 'linear-gradient(135deg, ' + profileColor + '26, transparent)' }}
                        >
                          <span
                            className="mb-3 grid size-12 place-items-center rounded-2xl text-base font-bold"
                            style={{ background: profileColor, color: profileInk }}
                          >
                            {initials(current.name)}
                          </span>
                          <h3 className="text-lg font-semibold">{current.name}</h3>
                          <p className="mt-1 text-xs text-text-secondary">
                            {[current.designation, current.department, current.code].filter(Boolean).join(' · ')}
                          </p>
                        </div>
                        <label className="block text-xs font-semibold">
                          <span className="mb-1.5 flex items-center gap-1.5">
                            <GitFork size={14} />
                            Reports to
                          </span>
                          <select
                            className={field}
                            value={current.manager_id ?? ''}
                            onChange={(e) => editPerson({ managerId: e.target.value || null })}
                          >
                            <option value="">No reporting manager</option>
                            {managers.map((p) => (
                              <option key={p.id} value={p.id}>
                                {p.name} · {p.code}
                              </option>
                            ))}
                          </select>
                        </label>
                        {!current.manager_id &&
                          current.manager_hint &&
                          edits[current.id]?.managerId === undefined && (
                            <p className="text-xs text-amber-700">
                              Check the imported manager: {current.manager_hint}
                            </p>
                          )}
                        <label className="flex items-center justify-between gap-2 border-t border-border pt-4 text-sm font-medium">
                          Can raise hiring requests
                          <input
                            className="org-switch"
                            type="checkbox"
                            role="switch"
                            checked={!!current.user_id && grants.has(current.user_id)}
                            disabled={!current.login_active || !current.user_id}
                            onChange={(e) => editPerson({ canRaise: e.target.checked })}
                          />
                        </label>
                        {!current.login_active && (
                          <p className="text-xs text-text-secondary">
                            Link an active employee login to grant access.
                          </p>
                        )}
                        {current.user_id && (current.hr_eligible || hrReviewers.includes(current.user_id)) && (
                          <label className="flex items-center justify-between gap-2 text-sm font-medium">
                            HR requisition approver
                            <input
                              type="checkbox"
                              role="switch"
                              className="org-switch"
                              checked={hrReviewers.includes(current.user_id)}
                              disabled={!current.login_active && !hrReviewers.includes(current.user_id)}
                              onChange={(e) =>
                                setHrReviewers(
                                  e.target.checked
                                    ? [...hrReviewers, current.user_id!]
                                    : hrReviewers.filter((id) => id !== current.user_id),
                                )
                              }
                            />
                          </label>
                        )}
                        {current.department && current.user_id && current.login_active && (
                          <label className="flex items-center justify-between gap-2 text-sm font-medium">
                            Head of {current.department}
                            <input
                              className="org-switch"
                              type="checkbox"
                              checked={heads.some(
                                (h) =>
                                  deptKey(h.department) === deptKey(current.department) &&
                                  h.userId === current.user_id,
                              )}
                              onChange={(e) => {
                                const rest = heads.filter(
                                  (h) => deptKey(h.department) !== deptKey(current.department),
                                );
                                setHeads(
                                  e.target.checked
                                    ? [...rest, { department: current.department!, userId: current.user_id! }]
                                    : rest,
                                );
                              }}
                            />
                          </label>
                        )}
                        <HrRouting key={orgId} orgId={orgId} people={people} department={current.department}/>
                        <div className="rounded-xl border border-border bg-surface-elevated/60 p-3">
                          <h4 className="flex items-center gap-1.5 text-xs font-bold">
                            <BadgeCheck size={15} className="text-primary" />
                            Company HR approvers
                          </h4>
                          <p className="my-2 text-xs text-text-secondary">
                            {hrReviewers.length
                              ? 'The first decision completes the HR review.'
                              : 'Select an HR employee to assign an approver.'}
                          </p>
                          <div className="flex flex-wrap gap-1">
                            {reviewerPeople.map((person) => (
                              <button
                                key={person.id}
                                type="button"
                                onClick={() => {
                                  setDepartment('');
                                  setQuery('');
                                  setAllowedOnly(false);
                                  select(person.id);
                                }}
                                className={'rounded-lg px-2 py-1 text-xs font-semibold ' + TONE.v}
                              >
                                {person.name}
                              </button>
                            ))}
                          </div>
                          {hrReviewers
                            .filter((id) => !reviewerPeople.some((person) => person.user_id === id))
                            .map((id) => (
                              <button
                                key={id}
                                type="button"
                                className="mt-1 block text-xs text-primary underline"
                                onClick={() => setHrReviewers((list) => list.filter((userId) => userId !== id))}
                              >
                                Remove reviewer outside the active directory · {id.slice(-6)}
                              </button>
                            ))}
                        </div>
                      </>
                    ) : (
                      <p className="text-sm text-text-secondary">
                        Select an employee to edit their reporting line and access.
                      </p>
                    )}
                  </aside>
                </div>
              </section>
            ) : (
              <section className={GLASS + ' overflow-hidden'}>
                <header className="border-b border-border p-4 sm:p-5">
                  <h2 className={H2 + ' flex items-center gap-2.5'}>
                    <span className={'grid size-9 place-items-center rounded-xl ' + TONE.v}>
                      <Bell size={18} />
                    </span>
                    Requisition notifications
                  </h2>
                  <p className="mt-2 text-sm text-text-secondary">
                    Choose who gets each update. Directors receive every event on at least one channel.
                  </p>
                </header>
                <div className="grid md:grid-cols-[250px_minmax(0,1fr)]">
                  <div className="border-b border-border bg-surface-elevated/70 p-3 md:border-r md:border-b-0">
                    <div className="hidden md:block">
                      <p className="mb-2 px-2 text-xs font-semibold text-text-secondary">Requisition events</p>
                      {keys(events).map((s) => (
                        <button
                          key={s}
                          type="button"
                          aria-pressed={stage === s}
                          onClick={() => setStage(s)}
                          className={
                            'mb-1 flex w-full items-center gap-2 rounded-xl px-3 py-2.5 text-left text-sm ' +
                            (stage === s
                              ? 'bg-primary/10 font-semibold text-primary-dark'
                              : 'text-text-secondary hover:bg-surface')
                          }
                        >
                          <span
                            className={
                              'size-2 shrink-0 rounded-full ' + (stage === s ? 'bg-primary' : 'bg-border')
                            }
                          />
                          {events[s]}
                          {s === stage && <ChevronRight size={14} className="ml-auto shrink-0" />}
                        </button>
                      ))}
                    </div>
                    <label className="block text-xs font-semibold md:hidden">
                      Event
                      <select
                        className={field + ' mt-1'}
                        value={stage}
                        onChange={(e) => setStage(e.target.value as Stage)}
                      >
                        {keys(events).map((s) => (
                          <option key={s} value={s}>
                            {events[s]}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                  <div className="min-w-0 overflow-x-auto p-3 sm:p-5">
                    <h3 className="mb-4 flex items-center gap-2 text-base font-bold">
                      <Send size={16} className="text-primary" />
                      {events[stage]}
                    </h3>
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="border-b border-border text-xs text-text-secondary">
                          <th className="py-3 text-left">Recipient</th>
                          {keys(channels).map((c) => {
                            const [Icon, tone] = channelStyles[c];
                            return (
                              <th key={c}>
                                <span className={'inline-flex items-center gap-1 rounded-md px-2 py-1 ' + tone}>
                                  <Icon size={13} className="hidden sm:inline" />
                                  {channels[c]}
                                </span>
                              </th>
                            );
                          })}
                        </tr>
                      </thead>
                      <tbody>
                        {keys(recipients).map((r) => {
                          const [Icon, tone] = roleStyles[r];
                          return (
                            <tr key={r} className="border-b border-border last:border-0">
                              <th scope="row" className="py-3 text-left font-medium">
                                <span className="inline-flex items-center gap-2">
                                  <i
                                    className={
                                      'hidden size-7 items-center justify-center rounded-lg sm:flex ' + tone
                                    }
                                  >
                                    <Icon size={14} />
                                  </i>
                                  {recipients[r]}
                                </span>
                              </th>
                              {keys(channels).map((c) => (
                                <td key={c} className="text-center">
                                  <input
                                    aria-label={recipients[r] + ' ' + channels[c]}
                                    type="checkbox"
                                    checked={rules[stage][r].includes(c)}
                                    disabled={
                                      r === 'director' && rules[stage][r].length === 1 && rules[stage][r][0] === c
                                    }
                                    onChange={() => toggle(r, c)}
                                    className="org-switch"
                                    style={{ '--switch-color': channelStyles[c][2] } as React.CSSProperties}
                                  />
                                </td>
                              ))}
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              </section>
            )}
          </fieldset>
          <div className="sticky bottom-2 z-20 grid grid-cols-2 items-center gap-2 sm:flex rounded-xl border border-border bg-surface px-4 py-2.5 shadow-md">
            <span role="status" className="col-span-2 mr-auto inline-flex items-center gap-2 text-sm">
              {dirty ? (
                <span className="size-2 rounded-full bg-amber-500" />
              ) : (
                <Check size={15} className="text-success" />
              )}
              {busy
                ? 'Saving changes…'
                : dirty
                  ? dirty + ' unsaved ' + (dirty === 1 ? 'change' : 'changes')
                  : 'All changes saved'}
            </span>
            <button type="button" disabled={!dirty || busy} className={BTN} onClick={() => restore(saved)}>
              <RotateCcw size={14} />
              Discard
            </button>
            <button
              type="button"
              disabled={!dirty || busy || conflict}
              className={BTN_PRI + ' dark:bg-[#087f9c]'}
              onClick={save}
            >
              <Save size={14} />
              Save
            </button>
          </div>
          {tab === 'Organisation' && (
            <details
              onToggle={(event) => setShowOther(event.currentTarget.open)}
              className="rounded-xl border border-border bg-surface p-4"
            >
              <summary className="cursor-pointer text-sm font-semibold">Other HR settings</summary>
              <div className="mt-4 space-y-4">{showOther && otherSettings}</div>
            </details>
          )}
        </>
      )}
      {openedNotifications && <div hidden={tab !== 'Notifications'}><HrmsNotificationSettings key={orgId} orgId={orgId}/>{approvalSettings}</div>}
    </div>
  );
}
