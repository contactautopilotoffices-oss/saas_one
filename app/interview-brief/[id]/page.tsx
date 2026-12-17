import { notFound } from 'next/navigation';
import Image from 'next/image';
import { CalendarDays, ArrowUpRight, ClipboardCheck } from 'lucide-react';
import { getRecord } from '@/backend/lib/candidates/records';
import { interviewFeedback } from '@/backend/lib/candidates/interview-feedback';
import { leadershipPath } from '@/backend/lib/candidates/leadership';
import { reportReady } from '@/backend/lib/candidates/leadership-copy';
import { istLabel } from '@/backend/lib/candidates/interview-invite';
import './brief.css';
import Documents from './Documents';
import { briefAccess } from './access';

export default async function Brief({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { db, org, i, p, user, applicationId } = await briefAccess(id);
  const [person, panel, cv, history] = await Promise.all([
    getRecord(db, org, applicationId),
    db
      .from('recruitment_scorecards')
      .select('panel_name,panel_user_id,panel_profile_id,submitted_at,overall,ratings,comments,recommendation')
      .eq('organization_id', org)
      .eq('interview_id', id),
    db
      .from('candidate_resume_files')
      .select('id')
      .eq('organization_id', org)
      .eq('candidate_id', i.candidate_id)
      .eq('status', 'ready')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle(),
    db
      .from('recruitment_interviews')
      .select('id,round,at_local,status')
      .eq('organization_id', org)
      .eq('candidate_id', i.candidate_id)
      .eq('position_id', i.position_id)
      .contains('leadership_ids', [user.id])
      .lt('at', i.at)
      .order('at', { ascending: false }),
  ]);
  if (person.candidateId !== i.candidate_id) notFound();
  if (panel.error || cv.error || history.error) throw panel.error || cv.error || history.error;
  const feedback = i.status === 'done' ? await interviewFeedback(db, org, i.candidate_id, id, true) : null;
  const ai = feedback?.analysis;
  const ready = reportReady(
    panel.data.map((c) => !!c.submitted_at),
    ai,
  );
  const join = i.status === 'scheduled' && /^\/[a-zA-Z0-9]/.test(i.join_path ?? '') ? i.join_path : null;
  const fields = [
    [
      'Experience',
      person.totalExpMonths != null
        ? Math.floor(person.totalExpMonths / 12) + ' yr ' + (person.totalExpMonths % 12) + ' mo'
        : null,
    ],
    ['Location', person.location],
    ['Current role', person.currentDesignation],
    ['Company', person.currentOrganization],
    ['Notice period', person.noticePeriodDays != null ? person.noticePeriodDays + ' days' : null],
    ['Source', person.candidateSource],
    ['Email', person.email],
    ['Phone', person.phone],
  ];
  return (
    <main className="interview-brief">
      <header>
        <Image src="/apply/assets/autopilot-wordmark.png" alt="Autopilot" width={150} height={32} unoptimized />
        <span>Private · Interview {ready ? 'report' : 'details'}</span>
      </header>
      <article>
        <div className="brief-line">
          <span>
            {p.department} / {i.round}
          </span>
          <strong>
            {ready
              ? 'Report ready'
              : i.status === 'done'
                ? 'Waiting for analysis and scorecards'
                : i.status.replaceAll('_', ' ')}
          </strong>
        </div>
        <h1>{person.fullName}</h1>
        <p>{[p.title, p.location].filter(Boolean).join(' · ')}</p>
        <div className="brief-time">
          <CalendarDays size={20} />
          <b>{istLabel(i.at_local)}</b>
          <span>
            {i.duration_minutes} min · {i.mode === 'online' ? 'Video call' : i.venue || 'In person'}
          </span>
        </div>
        <p>
          {panel.data.length > 1 ? 'Interviewers' : 'Interviewer'} ·{' '}
          {panel.data.map((c) => c.panel_name).join(', ') || 'Unassigned'}
        </p>
        {join && (
          <nav>
            <a href={join}>
              Join video call <ArrowUpRight size={15} />
            </a>
          </nav>
        )}
      </article>
      <Documents id={id} cv={cv.data?.id} role={p.title} summary={p.summary} jd={p.jd_text} />
      <div className={ready ? 'brief-cols' : 'brief-overview'}>
        {ready && ai && (
          <div>
            {feedback?.notes?.summary && (
              <article>
                <h2>Interview summary</h2>
                <p>{feedback.notes.summary}</p>
              </article>
            )}
            <article>
              <h2>AI analysis</h2>
              <p>{ai.summary}</p>
              {ai.answers?.map((a, n) => (
                <section key={n}>
                  <b>
                    {a.topic} · {a.verdict}
                  </b>
                  <p>{a.note}</p>
                </section>
              ))}
              {[...(ai.concerns ?? []), ...(ai.redFlags ?? [])].map((c, n) => (
                <p key={n}>• {c.note}</p>
              ))}
              {ai.suggestedNextStep && (
                <section>
                  <b>Suggested next step</b>
                  <p>{ai.suggestedNextStep}</p>
                </section>
              )}
            </article>
            {panel.data.map((c, n) => (
              <article key={n}>
                <h2>
                  <ClipboardCheck size={20} />
                  {c.panel_name} · {c.overall}/5
                </h2>
                <strong>{c.recommendation}</strong>
                {Object.entries(c.ratings ?? {}).map(([k, v]) => (
                  <section key={k} className="brief-line">
                    {k}
                    <b>{String(v)}/5</b>
                  </section>
                ))}
                <p>{c.comments}</p>
              </article>
            ))}
          </div>
        )}
        <div>
          <article>
            <h2>Candidate profile</h2>
            <dl>
              {fields.map(
                ([k, v]) =>
                  v && (
                    <div key={k}>
                      <dt>{k}</dt>
                      <dd>{v}</dd>
                    </div>
                  ),
              )}
            </dl>
          </article>

          {history.data.length > 0 && (
            <article>
              <h2>Earlier rounds</h2>
              {history.data.map((r) => (
                <section key={r.id}>
                  <a href={leadershipPath(r.id)}>
                    {r.round} · {r.status}
                  </a>
                  <p>{istLabel(r.at_local)}</p>
                </section>
              ))}
            </article>
          )}
        </div>
      </div>
    </main>
  );
}
