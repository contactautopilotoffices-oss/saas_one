'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  ArrowUpRight,
  BriefcaseBusiness,
  CalendarClock,
  CheckCheck,
  ClipboardCheck,
  Clock3,
  FileSignature,
  Users,
} from 'lucide-react';
import type { DirectorReport, Scope } from '@/backend/lib/candidates/director';
import type { Offer } from '@/backend/lib/candidates/types';
import { indiaDay, workingDaysBetween, DAY } from '@/backend/lib/candidates/workdays';
import { exportWorkbook, approvalRows } from '../candidates/export-xlsx';
import { api, qs } from '../candidates/api';
import { K_CARD, K_BTN, K_BTN_PRIMARY, K_WELL } from '../candidates/page-kit';
import { Dialog, Spinner, UiProvider } from '../candidates/ui';
import { OfferCard } from '../candidates/OffersView';
import { RequisitionDrawer } from './RequisitionsView';
const money = (n: number) => '₹' + Number((n / 100000).toFixed(2)) + ' LPA';
const shortDate = (s: string) =>
  new Date(s).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' });
const sum = (rows: { total: number }[]) => rows.reduce((a, b) => a + b.total, 0);
const input = 'rounded-xl border border-border bg-surface px-3 py-2 text-sm';
const tones = ['#008b9e', '#a766d5', '#ca851c', '#3875bc', '#249072', '#bf5565'];

function Bars({ rows }: { rows: { label: string; value: number }[] }) {
  const max = Math.max(1, ...rows.map((x) => x.value));
  return (
    <div className="mt-4 space-y-3">
      {rows.length ? (
        rows.map((r, i) => (
          <div
            key={r.label}
            className="grid grid-cols-[minmax(5rem,1fr)_2fr_2rem] items-center gap-2 text-xs"
          >
            <span className="break-words">{r.label}</span>
            <div className="h-2 rounded-full bg-muted">
              <div
                className="h-full rounded-full"
                style={{ width: (r.value / max) * 100 + '%', background: tones[i % tones.length] }}
              />
            </div>
            <strong className="text-right tabular-nums">{r.value}</strong>
          </div>
        ))
      ) : (
        <p className="text-sm text-text-secondary">No candidates in this scope.</p>
      )}
    </div>
  );
}

export default function DirectorDashboard({
  orgId,
  refreshVersion,
}: {
  orgId: string;
  refreshVersion: number;
}) {
  const [message, setMessage] = useState('');
  const ui = useMemo(
    () => ({
      notify: (text: string) => setMessage(text),
      reportError: (failure: { error: string }) => setMessage(failure.error),
    }),
    [],
  );
  const [data, setData] = useState<DirectorReport | null>(null),
    [error, setError] = useState(''),
    [version, reload] = useState(0);
  const [dept, setDept] = useState(''),
    [property, setProperty] = useState(''),
    [days, setDays] = useState(90);
  const [req, setReq] = useState<string | null>(null),
    [offerId, setOfferId] = useState(''),
    [offer, setOffer] = useState<Offer | null>(null),
    [offerError, setOfferError] = useState('');
  const [detail, setDetail] = useState<number | null>(null);
  useEffect(() => {
    const c = new AbortController();
    setError('');
    void api<DirectorReport>('/api/recruitment/director' + qs({ orgId, days }), { signal: c.signal }).then(
      (r) => {
        if (!c.signal.aborted) {
          if (r.ok) setData(r.data);
          else setError(r.error);
        }
      },
    );
    return () => c.abort();
  }, [orgId, days, version, refreshVersion]);
  useEffect(() => {
    if (!offerId) return;
    const c = new AbortController();
    setOffer(null);
    setOfferError('');
    void api<{ offer: Offer }>('/api/recruitment/director' + qs({ orgId, offer: offerId }), {
      signal: c.signal,
    }).then((r) => {
      if (!c.signal.aborted) {
        if (r.ok) setOffer(r.data.offer);
        else setOfferError(r.error);
      }
    });
    return () => c.abort();
  }, [offerId, orgId]);
  const refresh = () => reload((v) => v + 1);
  if (error)
    return (
      <div role="alert" className={K_WELL + ' p-5'}>
        {error}{' '}
        <button className={K_BTN} onClick={refresh}>
          Retry
        </button>
      </div>
    );
  if (!data) return <Spinner />;
  const all = [
    ...data.positions,
    ...data.inbox,
    ...data.waits,
    ...data.offers,
    ...data.plan,
    ...data.events,
    ...data.pipeline,
  ];
  const scoped = (s: Scope) => (!dept || s.department === dept) && (!property || s.property === property);
  const depts = [...new Set(all.map((x) => x.department).filter(Boolean))].sort();
  const props = [
    ...new Set(
      all
        .filter((x) => !dept || x.department === dept)
        .map((x) => x.property)
        .filter(Boolean),
    ),
  ].sort();
  const now = new Date(),
    today = indiaDay(now),
    upcoming = indiaDay(new Date(+now + 30 * DAY)),
    start = indiaDay(new Date(+now - (days - 1) * DAY));
  const waits = data.waits.filter(scoped),
    events = data.events.filter(scoped),
    inbox = data.inbox.filter(scoped);
  const positions = data.positions.filter(scoped),
    offers = data.offers.filter(scoped);
  const cards = [
    { title: 'Open roles', icon: BriefcaseBusiness, rows: positions },
    {
      title: 'Past hiring target',
      icon: Clock3,
      rows: positions.filter((p) => workingDaysBetween(new Date(p.opened), now, data.holidays) > p.target),
    },
    {
      title: 'Awaiting offer response',
      icon: FileSignature,
      rows: offers.filter((o) => o.status === 'released'),
    },
    {
      title: 'Joining in 30 days',
      icon: CalendarClock,
      rows: offers.filter(
        (o) =>
          o.status === 'accepted' && o.joining_date && o.joining_date >= today && o.joining_date < upcoming,
      ),
    },
    {
      title: 'Joined this month',
      icon: Users,
      rows: offers.filter(
        (o) => o.joined_at && indiaDay(new Date(o.joined_at)).slice(0, 7) === today.slice(0, 7),
      ),
    },
  ];
  const monthly = new Map<string, number[]>();
  for (let d = start.slice(0, 7) + '-01'; d.slice(0, 7) <= today.slice(0, 7); ) {
    monthly.set(d.slice(0, 7), [0, 0, 0]);
    const next = new Date(d + 'T00:00:00Z');
    next.setUTCMonth(next.getUTCMonth() + 1);
    d = next.toISOString().slice(0, 10);
  }
  for (const o of offers) {
    [
      o.released_at,
      ['accepted', 'joined', 'dropped'].includes(o.status) ? o.response_at : null,
      o.joined_at,
    ].forEach((t, i) => {
      if (t) {
        const day = indiaDay(new Date(t)),
          bucket = monthly.get(day.slice(0, 7));
        if (bucket && day >= start && day <= today) bucket[i]++;
      }
    });
  }
  const plan = data.plan.filter(scoped),
    teams = [...new Set(plan.map((x) => x.department ?? 'Unassigned'))].sort();
  const series = data.pipeline.filter(scoped),
    stages = [...new Set(series.map((s) => s.stage))]
      .map((label) => ({ label, value: sum(series.filter((x) => x.stage === label)) }))
      .sort((a, b) => b.value - a.value);
  const maxMonth = Math.max(1, ...Array.from(monthly.values()).flat());
  return (
    <UiProvider value={ui}>
      <div className="space-y-4 pb-8">
        {message && (
          <p role="status" className={K_WELL + ' p-3 text-sm'}>
            {message}{' '}
            <button className={K_BTN} onClick={() => setMessage('')}>
              Dismiss
            </button>
          </p>
        )}
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="flex flex-wrap gap-3">
            <label className="grid gap-1 text-xs text-text-secondary">
              Department
              <select
                aria-label="Department"
                className={input}
                value={dept}
                onChange={(e) => {
                  setDept(e.target.value);
                  setProperty('');
                }}
              >
                <option value="">All departments</option>
                {depts.map((x) => (
                  <option key={x} value={x!}>
                    {x}
                  </option>
                ))}
              </select>
            </label>
            <label className="grid gap-1 text-xs text-text-secondary">
              Property
              <select className={input} value={property} onChange={(e) => setProperty(e.target.value)}>
                <option value="">All properties</option>
                {props.map((x) => (
                  <option key={x} value={x!}>
                    {x}
                  </option>
                ))}
              </select>
            </label>
            <label className="grid gap-1 text-xs text-text-secondary">
              Chart and update period
              <select className={input} value={days} onChange={(e) => setDays(+e.target.value)}>
                {[30, 90, 180, 365].map((n) => (
                  <option value={n} key={n}>
                    Last {n} days
                  </option>
                ))}
              </select>
            </label>
          </div>
        </div>
        <section className="recruitment-hero rounded-2xl border border-primary/30 p-5">
          <div className="flex items-center gap-3">
            <ClipboardCheck className="text-primary" />
            <h2 className="text-xl font-bold">Waiting for my approval</h2>
            <strong className="rounded-full bg-primary px-2.5 text-sm text-white">{inbox.length}</strong>
            <button type="button" className={K_BTN} onClick={() => void exportWorkbook(orgId, 'director-approvals.xlsx', approvalRows(inbox), setMessage)}>Export to Excel</button>
          </div>
          {inbox.length ? (
            <ul className="mt-4 divide-y divide-border">
              {inbox.map((i) => (
                <li key={i.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                  <div>
                    <span className="text-xs font-semibold text-primary">
                      {i.kind} · {i.department ?? 'Company'}
                    </span>
                    <h3 className="font-semibold">{i.title}</h3>
                    <p className="text-sm">
                      {i.reason}
                      {i.amount != null ? ' · ' + money(i.amount) : ''}
                      {i.limit != null
                        ? ' / ' +
                          money(i.limit) +
                          (i.kind === 'Offer' ? ' approved maximum' : ' director threshold')
                        : ''}
                    </p>
                    <p className="text-xs text-text-secondary">
                      Raised by {i.owner} · Waiting since {shortDate(i.since)}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-3">
                    {i.hrReview && (
                      <span className="text-xs text-text-secondary">
                        HR {i.hrReview.action.replaceAll('_', ' ')} · {i.hrReview.by_name || 'HR team'} ·{' '}
                        {shortDate(i.hrReview.created_at)}
                      </span>
                    )}
                    <button
                      className={K_BTN_PRIMARY}
                      aria-label={'Review ' + i.title}
                      onClick={() => (i.kind === 'Request' ? setReq(i.id) : setOfferId(i.id))}
                    >
                      Review <ArrowUpRight size={15} />
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-4 flex items-center gap-2 text-sm">
              <CheckCheck size={18} /> You’re up to date. No decisions waiting in this scope.
            </p>
          )}
        </section>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
          {cards.map((c, i) => (
            <button
              key={c.title}
              className={K_CARD + ' p-4 text-left hover:border-primary'}
              onClick={() => setDetail(i)}
            >
              <c.icon size={19} style={{ color: tones[i] }} />
              <strong className="my-2 block text-3xl tabular-nums">{c.rows.length}</strong>
              <span className="text-xs font-semibold">{c.title}</span>
            </button>
          ))}
        </div>
        <div className="grid gap-4 xl:grid-cols-3">
          <section className={K_CARD + ' p-4'}>
            <h3 className="font-bold">Approved headcount by department</h3>
            <p className="mt-1 text-xs text-text-secondary">In plan / out of plan / unclassified</p>
            {teams.length ? (
              teams.map((team) => {
                const rows = plan.filter((x) => (x.department ?? 'Unassigned') === team),
                  values = [true, false, null].map((flag) => sum(rows.filter((x) => x.in_plan === flag)));
                return (
                  <div className="mt-4" key={team}>
                    <div className="flex justify-between gap-2 text-xs">
                      <span>{team}</span>
                      <strong>{values.join(' / ')}</strong>
                    </div>
                    <div className="mt-2 flex h-2 overflow-hidden rounded-full bg-muted">
                      {values.map((v, i) => (
                        <span
                          key={i}
                          style={{
                            width: (v / Math.max(1, sum(rows))) * 100 + '%',
                            background: [tones[0], tones[2], '#89949c'][i],
                          }}
                        />
                      ))}
                    </div>
                  </div>
                );
              })
            ) : (
              <p className="mt-4 text-sm text-text-secondary">No approved requests in this period.</p>
            )}
          </section>
          <section className={K_CARD + ' p-4'}>
            <h3 className="font-bold">Candidates by stage</h3>
            <p className="mt-1 text-xs text-text-secondary">Current pipeline for open roles</p>
            <Bars rows={stages} />
          </section>
          <section className={K_CARD + ' p-4'}>
            <h3 className="font-bold">Offer outcomes by month</h3>
            <div className="mt-2 flex flex-wrap gap-3 text-xs">
              {['Released', 'Accepted', 'Joined'].map((v, i) => (
                <span key={v}>
                  <b style={{ color: tones[i] }}>●</b> {v}
                </span>
              ))}
            </div>
            <div className="mt-4 max-h-64 space-y-2 overflow-y-auto">
              {[...monthly].map(([m, values]) => (
                <div key={m} className="grid grid-cols-[4rem_1fr_auto] items-center gap-2 text-xs">
                  <span>
                    {new Date(m + '-01').toLocaleDateString('en-IN', {
                      month: 'short',
                      year: '2-digit',
                      timeZone: 'UTC',
                    })}
                  </span>
                  <div className="space-y-0.5">
                    {values.map((v, i) => (
                      <div
                        key={i}
                        className="h-1.5 rounded"
                        style={{ width: (v / maxMonth) * 100 + '%', background: tones[i] }}
                      />
                    ))}
                  </div>
                  <strong>{values.join(' / ')}</strong>
                </div>
              ))}
            </div>
          </section>
        </div>
        <div className="grid gap-4 lg:grid-cols-2">
          <section className={K_CARD + ' p-5'}>
            <h3 className="font-bold">Where hiring is waiting</h3>
            <div className="mt-3 max-h-80 divide-y divide-border overflow-y-auto">
              {waits.length ? (
                waits.map((w, i) => (
                  <div className="py-2" key={w.id + i}>
                    <strong className="text-sm">{w.title}</strong>
                    <p className="text-sm">
                      {w.task} · {w.owner || 'Unassigned'}
                    </p>
                    <p className="text-xs text-text-secondary">
                      {[w.department, w.property].filter(Boolean).join(' · ')} ·{' '}
                      {workingDaysBetween(new Date(w.since), now, data.holidays)} working days
                    </p>
                  </div>
                ))
              ) : (
                <p className="text-sm">No pending reviews.</p>
              )}
            </div>
          </section>
          <section className={K_CARD + ' p-5'}>
            <h3 className="font-bold">Recruitment updates</h3>
            <div className="mt-3 max-h-80 divide-y divide-border overflow-y-auto">
              {events.length ? (
                events.map((e, i) => (
                  <div className="py-2" key={i}>
                    <p className="text-sm font-semibold">
                      {e.title} · {e.event}
                    </p>
                    <p className="text-xs text-text-secondary">
                      {e.actor || 'Recruitment'} · {shortDate(e.at)}
                    </p>
                  </div>
                ))
              ) : (
                <p className="text-sm">No updates in this period.</p>
              )}
            </div>
          </section>
        </div>
        {req && <RequisitionDrawer orgId={orgId} id={req} onClose={() => setReq(null)} onChanged={refresh} />}
        {offerId && (
          <Dialog open title="Review offer" labelId="director-offer" onClose={() => setOfferId('')} size="lg">
            {offerError ? (
              <p role="alert">{offerError}</p>
            ) : offer ? (
              <OfferCard
                orgId={orgId}
                offer={offer}
                canManage={false}
                onChanged={() => {
                  setOfferId('');
                  refresh();
                }}
              />
            ) : (
              <Spinner />
            )}
          </Dialog>
        )}
        {detail !== null && (
          <Dialog open title={cards[detail].title} onClose={() => setDetail(null)} labelId="director-metric">
            <ul className="divide-y divide-border">
              {cards[detail].rows.map((r) => (
                <li key={r.id} className="py-2">
                  <strong>{r.title || 'Open role'}</strong>
                  <p className="text-xs text-text-secondary">
                    {[r.department, r.property, 'joining_date' in r && r.joining_date]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                </li>
              ))}
            </ul>
            {!cards[detail].rows.length && <p>No records in this scope.</p>}
          </Dialog>
        )}
      </div>
    </UiProvider>
  );
}
