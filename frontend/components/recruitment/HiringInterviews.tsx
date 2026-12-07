'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { CalendarDays, ChevronDown, FileCheck2, MessageSquareText, Users } from 'lucide-react';
import { api, qs } from '@/frontend/components/candidates/api';
import { K_CARD, K_BTN, K_BTN_PRIMARY, K_WELL } from '@/frontend/components/candidates/page-kit';
import { Dialog } from '@/frontend/components/candidates/ui';
import type { InterviewFeedback } from '@/backend/lib/candidates/interview-feedback';
import type { Requisition } from '@/backend/lib/candidates/types';
import HiringManagerCandidates from './HiringManagerCandidates';

export interface HiringInterview {
  card_id: string;
  interview_id: string;
  candidate_name: string;
  position_id: string | null;
  role_title: string | null;
  panel_name: string;
  panel_names: string[];
  round_name: string;
  scheduled_at: string;
  mode: string;
  venue: string | null;
  status: string;
  own: boolean;
  submitted_at: string | null;
  overall: number | null;
  recommendation: string | null;
  comments: string | null;
  ratings: Record<string, number>;
}
const due = (i: HiringInterview) => i.own && i.status === 'done' && !i.submitted_at;
const date = (s: string) =>
  new Date(s).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' });
const status = (i: HiringInterview) =>
  i.submitted_at
    ? 'Submitted'
    : due(i)
      ? 'Feedback due'
      : ({ no_show: 'No-show', cancelled: 'Cancelled', scheduled: 'Scheduled' }[i.status] ?? 'Awaiting feedback');

export default function InterviewHistory({ orgId, interviewId }: { orgId: string; interviewId: string | null }) {
  const [interviews, setInterviews] = useState<HiringInterview[] | null>(null);
  const [requests, setRequests] = useState<Requisition[]>([]);
  const [page, setPage] = useState(0);
  const [more, setMore] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    const ctrl = new AbortController();
    void api<{ requisitions: Requisition[] }>('/api/recruitment/requisitions' + qs({ orgId }), { signal: ctrl.signal }).then(res => {
      if (res.ok && !ctrl.signal.aborted) setRequests(res.data.requisitions);
    });
    return () => ctrl.abort();
  }, [orgId]);
  useEffect(() => {
    const ctrl = new AbortController();
    const load = (query: Record<string, string | number>) => api<{ interviews: HiringInterview[] }>(
      '/api/recruitment/interview-history' + qs({ orgId, ...query }), { signal: ctrl.signal });
    void Promise.all([load({ page }), !page && interviewId ? load({ interview: interviewId }) : null]).then(([result, linked]) => {
      if (ctrl.signal.aborted) return;
      if (!result.ok) { setError(result.error); return; }
      setError(linked && !linked.ok ? linked.error : '');
      setInterviews(current => [...new Map([...(page ? current ?? [] : []), ...result.data.interviews,
        ...(linked?.ok ? linked.data.interviews : [])].map(i => [i.card_id, i])).values()]);
      setMore(result.data.interviews.length === 100);
    });
    return () => ctrl.abort();
  }, [orgId, interviewId, page]);
  return <div className="space-y-4">
    {error && <p role="alert">{error}</p>}
    {!error && !interviews?.length && <p role="status">{interviews ? 'No interviews to show.' : 'Loading interviews…'}</p>}
    {interviews && <HiringInterviews orgId={orgId} interviews={interviews} requests={requests} interviewId={interviewId} />}
    {more && <button className={K_BTN} onClick={() => setPage(p => p + 1)}>Load older interviews</button>}
    <HiringManagerCandidates orgId={orgId} />
  </div>;
}

function HiringInterviews({
  orgId,
  interviews,
  requests,
  interviewId,
}: {
  orgId: string;
  interviews: HiringInterview[];
  requests: Requisition[];
  interviewId: string | null;
}) {
  const [selected, setSelected] = useState<HiringInterview | null>(null);
  const followed = useRef('');
  useEffect(()=>{
    const id=interviewId;
    const match=id && interviews.find(i=>i.interview_id===id);
    if(match && followed.current!==id) {followed.current=id;setSelected(match);}
  },[interviews, interviewId]);
  const groups = new Map<string, HiringInterview[]>();
  for (const interview of interviews) {
    const key = interview.position_id ?? interview.role_title ?? 'Interview';
    const group = groups.get(key);
    if (group) group.push(interview);
    else groups.set(key, [interview]);
  }
  if (!groups.size) return null;
  const waiting = interviews.filter(due).length;
  return (
    <section aria-label="Interview history" className="space-y-3">
      <div className="flex items-center gap-3">
        <span className="grid size-10 place-items-center rounded-xl bg-primary/15 text-primary">
          <CalendarDays size={20} />
        </span>
        <div>
          <h2 className="font-display text-lg font-bold">Interviews by role</h2>
          <p className="text-sm text-text-secondary">
            {waiting ? waiting + ' awaiting your feedback' : 'Interview history and submitted feedback'}
          </p>
        </div>
      </div>
      {[...groups.entries()].map(([key, items]) => {
        const req = requests.find((r) => r.positionId === key);
        return (
          <section className={K_CARD + ' overflow-hidden'} key={key}>
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border bg-primary/5 px-4 py-3">
              <div>
                <h3 className="text-base font-bold">{items[0].role_title || 'Interview'}</h3>
                <p className="text-xs text-text-secondary">
                  {[req?.requisitionNo, req?.department, req?.location].filter(Boolean).join(' · ') ||
                    'Interview panel'}
                </p>
              </div>
              {req && (
                <Link className={K_BTN} href={`/${orgId}/recruitment` + qs({ view: 'requisitions', request: req.id })}>
                  Open request
                </Link>
              )}
            </div>
            <div className="divide-y divide-border">
              {items.map((i) => (
                <button
                  type="button"
                  key={i.card_id}
                  onClick={() => setSelected(i)}
                  className="flex w-full items-center gap-2 px-4 py-3 text-left hover:bg-primary/5"
                >
                  <span
                    className={
                      'grid size-9 place-items-center rounded-full ' +
                      (due(i)
                        ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                        : 'bg-violet-500/15 text-violet-700 dark:text-violet-300')
                    }
                  >
                    <Users size={16} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <strong className="block">{i.candidate_name}</strong>
                    <span className="text-xs text-text-secondary">
                      {[i.round_name, date(i.scheduled_at), !i.own && i.panel_name].filter(Boolean).join(' · ')}
                    </span>
                  </span>
                  <span
                    className={
                      'rounded-full px-3 py-1 text-xs font-semibold ' +
                      (i.submitted_at
                        ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                        : due(i)
                          ? 'bg-amber-500/15 text-amber-800 dark:text-amber-300'
                          : 'bg-primary/10 text-primary')
                    }
                  >
                    {status(i)}
                  </span>
                  <ChevronDown className="hidden shrink-0 sm:block" size={14} />
                </button>
              ))}
            </div>
          </section>
        );
      })}
      {selected && <FeedbackDialog org={orgId} row={selected} close={() => setSelected(null)} />}
    </section>
  );
}

function FeedbackDialog({ org, row, close }: { org: string; row: HiringInterview; close: () => void }) {
  const [feedback, setFeedback] = useState<(InterviewFeedback & {jd?:string | null; panel?:HiringInterview[]}) | null>(null),
    [error, setError] = useState(''),
    [opening, setOpening] = useState(false);
  useEffect(() => {
    const ctrl = new AbortController();
    void api<InterviewFeedback>('/api/recruitment/interview-history' + qs({ orgId: org, card: row.card_id }), {
      signal: ctrl.signal,
    }).then((r) => {
      if (!ctrl.signal.aborted) {
        if (r.ok) setFeedback(r.data);
        else setError(r.error);
      }
    });
    return () => ctrl.abort();
  }, [row.card_id, org]);
  const open = async () => {
    setOpening(true);
    const result = await api<{ url: string }>('/api/candidates/scorecards/open', {
      json: { orgId: org, scorecardId: row.card_id },
    });
    setOpening(false);
    if (result.ok) window.location.assign(result.data.url);
    else setError(result.error);
  };
  const ai = feedback?.analysis,
    notes = feedback?.notes;
  return (
    <Dialog
      open
      onClose={close}
      title={row.candidate_name + ' · ' + (row.round_name || 'Interview')}
      labelId="hiring-feedback"
      footer={
        row.own && !row.submitted_at && ['scheduled', 'done'].includes(row.status) ? (
          <button className={K_BTN_PRIMARY} onClick={open} disabled={opening}>
            {opening ? 'Opening…' : 'Fill scorecard'}
          </button>
        ) : undefined
      }
    >
      <div className="space-y-4 text-sm">
        <p>{[row.role_title, date(row.scheduled_at), row.mode, row.venue].filter(Boolean).join(' · ')}</p>
        <p className="text-text-secondary">Panel · {row.panel_names.filter(Boolean).join(', ')}</p>
        {error && <p role="alert">{error}</p>}
        <section className={K_WELL + ' p-4'}>
          <h3 className="flex items-center gap-2 font-bold">
            <MessageSquareText size={16} />
            Call summary and notes
          </h3>
          {notes ? (
            <>
              <p className="mt-2">{notes.summary}</p>
              {notes.sections.map((s, index) => (
                <div key={index}>
                  <b>{s.topic}</b>
                  <ul className="list-disc pl-5">
                    {s.points.map((v, j) => (
                      <li key={j}>{v}</li>
                    ))}
                  </ul>
                </div>
              ))}
              {!!notes.decisions.length && <p>Decisions · {notes.decisions.join(' · ')}</p>}
              <h4 className="mt-3 font-semibold">Action points</h4>
              {notes.actions.length ? (
                <ul className="list-disc pl-5">
                  {notes.actions.map((v, k) => (
                    <li key={k}>{v}</li>
                  ))}
                </ul>
              ) : (
                <p>No action points recorded.</p>
              )}
            </>
          ) : (
            <p>{feedback ? 'Meeting notes are not available yet.' : 'Loading meeting notes…'}</p>
          )}
        </section>
        {feedback?.jd && <details className={K_WELL+' p-3'}><summary className="cursor-pointer font-semibold">Job description</summary><p className="mt-2 whitespace-pre-wrap">{feedback.jd}</p></details>}
        {row.submitted_at ? (
          <>
            <section>
              <h3 className="flex items-center gap-2 font-bold">
                <FileCheck2 size={17} />
                {row.panel_name}’s scorecard
              </h3>
              <p>
                {row.overall}/5 · {row.recommendation} · {date(row.submitted_at)}
              </p>
              {Object.entries(row.ratings ?? {}).map(([k, v]) => (
                <p key={k}>
                  {k} · {v}/5
                </p>
              ))}
              <p>{row.comments}</p>
            </section>
            {feedback?.panel?.filter(card => card.card_id !== row.card_id && card.submitted_at).map(card =>
              <section key={card.card_id} className={K_WELL + ' p-4'}>
                <h3 className="font-bold">{card.panel_name}’s scorecard</h3>
                <p>{card.overall}/5 · {card.recommendation}</p>
                {Object.entries(card.ratings ?? {}).map(([skill, rating]) => <p key={skill}>{skill} · {rating}/5</p>)}
                <p>{card.comments}</p>
              </section>)}
            <section className="rounded-xl bg-violet-500/10 p-4">
              <h3 className="font-bold">AI interview analysis</h3>
              {ai ? (
                <>
                  <p>{ai.summary}</p>
                  <p>
                    Sentiment · {ai.overallSentiment} · Interest · {ai.interestLevel}
                  </p>
                  {ai.concerns?.map((c, i) => (
                    <p key={i}>{c.note}</p>
                  ))}
                  {ai.answers?.map((answer,i)=><p key={i}><strong>{answer.topic}</strong> · {answer.verdict} · {answer.note}</p>)}
              {ai.notCovered?.length ? <p>Still to cover · {ai.notCovered.join(', ')}</p> : null}
              {ai.redFlags?.map((flag,i)=><p key={i}>{flag.note}</p>)}
              <p>{ai.suggestedNextStep}</p>
                  {ai.nextRoundQuestions?.map((q, i) => (
                    <p key={i}>{q}</p>
                  ))}
                </>
              ) : (
                <p>{feedback ? 'Analysis is not available yet.' : 'Loading analysis…'}</p>
              )}
            </section>
          </>
        ) : (
          <p className="text-text-secondary">Submit your scorecard to unlock the AI interview analysis.</p>
        )}
      </div>
    </Dialog>
  );
}
