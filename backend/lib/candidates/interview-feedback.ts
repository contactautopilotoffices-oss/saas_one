import { reportWhatsAppParams } from './leadership-template';
import { leadershipEmail, reportCopy } from './leadership-email';
import {leadership,leadershipPath} from './leadership';
import {reportReady} from './leadership-copy';
import {loadHrRules,logDelivery,permits} from './hr-routing';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ensureInterviewAnalysis,loadInterviewAnalyses } from './interview-analysis';
import { headOfDepartment, HR_ROLES, loadRecruitmentConfig } from './requisitions';
import { parsePhone } from './normalize';
import { channelEnabled } from './hrms-notifications';
import type { OrgPerson } from './org-workflow';
import type { FlowDeps } from './hiring';
import { emailLayout, textHtml } from './workflow-email';
import { deliveryChannels } from './hrms-notifications';

export async function interviewMeeting(client: SupabaseClient, org: string, candidate: string, interview: string) {
  const actions = () =>
    client
      .from('candidate_actions')
      .select('id,meta')
      .eq('organization_id', org)
      .eq('candidate_id', candidate)
      .eq('action', 'remark');
  const entry = await actions()
    .contains('meta', { kind: 'interview', interviewId: interview })
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (entry.error) throw entry.error;
  if (!entry.data) return null;
  if (entry.data.meta?.meetingId) return String(entry.data.meta.meetingId);
  const recording = await actions()
    .contains('meta', { kind: 'interview_recording', entryId: entry.data.id })
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (recording.error) throw recording.error;
  return (recording.data?.meta?.meetingId as string | undefined) ?? null;
}

export async function interviewFeedback(
  client: SupabaseClient,
  org: string,
  candidate: string,
  interview: string,
  submitted: boolean,
) {
  const meeting = await interviewMeeting(client, org, candidate, interview);
  if (!meeting) return { notes: null, analysis: null };
  const entry = await client.from('meeting_notes').select('summary,status').eq('id', meeting).eq('purpose', 'interview').maybeSingle();
  if (entry.error) throw entry.error;
  if (entry.data?.status !== 'ready') return { notes: null, analysis: null };
  const [tasks, analyses] = await Promise.all([
    client
      .from('meeting_note_tasks')
      .select('title')
      .eq('meeting_id', meeting)
      .neq('status', 'deleted')
      .order('position'),
    submitted ? loadInterviewAnalyses(client, org, candidate, [meeting]) : null,
  ]);
  if (tasks.error) throw tasks.error;
  const raw = entry.data.summary;
  const strings = (values: unknown): string[] =>
    Array.isArray(values) ? values.filter((v) => typeof v === 'string') : [];
  const notes: {
    summary: string;
    sections: { topic: string; points: string[] }[];
    decisions: string[];
    actions: string[];
  } | null = raw
      ? {
        summary: String(raw.summary ?? ''),
        sections: (Array.isArray(raw.notes) ? raw.notes : []).map((n: { topic?: string; points?: string[] }) => ({
          topic: String(n?.topic ?? ''),
          points: strings(n?.points),
        })),
        decisions: strings(raw.decisions),
        actions: (tasks.data ?? []).map((t) => String(t.title)),
      }
      : null;
  return { notes, analysis: analyses?.get(meeting)?.result ?? null };
}
export type InterviewFeedback = Awaited<ReturnType<typeof interviewFeedback>>;

// The database schedules this after either completion event. The lease also protects overlapping cron runs.
export async function deliverInterviewReports(client: SupabaseClient, depsFor: (org: string) => FlowDeps, deadline: number) {
  const list = await client.from('recruitment_interviews').select('id,organization_id,candidate_id,position_id,round,at,status_at,interviewer_ids,leadership_ids,leadership_options,report_due_at')
    .lte('report_due_at', new Date().toISOString()).eq('status', 'done').order('report_due_at').limit(20);
  if (list.error) throw list.error;
  for (const interview of list.data ?? []) {
    if (Date.now() > deadline) break;
    const lease = new Date(Date.now() + 5 * 60000).toISOString();
    const lock = await client.from('recruitment_interviews').update({ report_due_at: lease }).eq('id', interview.id).eq('report_due_at', interview.report_due_at).select('id').maybeSingle();
    if (lock.error) throw lock.error;
    if (!lock.data) continue;
    try {
      const org = interview.organization_id;
      const [cards, person, position] = await Promise.all([
        client.from('recruitment_scorecards').select('id,panel_user_id,panel_profile_id,panel_name,submitted_at,overall,recommendation,comments,ratings').eq('organization_id', org).eq('interview_id', interview.id),
        client.from('candidates').select('full_name').eq('organization_id', org).eq('id', interview.candidate_id).is('removed_at', null).is('do_not_contact_at', null).maybeSingle(),
        client.from('candidate_positions').select('title,department,jd_text,summary').eq('organization_id', org).eq('id', interview.position_id).maybeSingle(),
      ]);
      if (cards.error || person.error || position.error) throw cards.error || person.error || position.error;
      const panel = cards.data ?? [];
      const ready = panel.length && panel.every(c => c.submitted_at) && interview.interviewer_ids.every((id: string) => panel.some(c => (c.panel_user_id ?? c.panel_profile_id) === id));
      if (ready && person.data && position.data) {
        const feedback = await interviewFeedback(client, org, interview.candidate_id, interview.id, true);
        const rules=await loadHrRules(client,org);
        const leaders=new Set(interview.leadership_ids?.length?(await leadership(client,org,position.data.department,interview.leadership_options?.extraIds)).filter(p=>interview.leadership_ids.includes(p.id)).map(p=>p.id):[]);
        const waiting=leaders.size>0&&!reportReady(panel.map(c=>!!c.submitted_at),feedback.analysis);
        if(waiting){
          const meeting=await interviewMeeting(client,org,interview.candidate_id,interview.id);
          if(meeting)await ensureInterviewAnalysis(client,meeting,{orgId:org});
        }
        // Give a recorded interview time to finish transcription and analysis before mailing the report.
        if (!feedback.analysis && Date.now() - Math.max(+new Date(interview.status_at), ...panel.map(c => +new Date(c.submitted_at))) < 3600000 &&
          await interviewMeeting(client, org, interview.candidate_id, interview.id)) continue;
        const [directory, roles, config] = await Promise.all([
          client.rpc('recruitment_org_people', { p_org: org }), client.rpc('recruitment_internal_roles', { p_org: org, p_user: null }), loadRecruitmentConfig(client, org),
        ]);
        if (directory.error || roles.error) throw directory.error || roles.error;
        const people = directory.data as OrgPerson[];
        const members = roles.data as { user_id: string; role: string }[];
        const active = new Set(members.map(record => record.user_id));
        const recipients = new Set<string>(members.filter(p => HR_ROLES.some(r => r === p.role)).map(p => p.user_id));
        if(interview.leadership_ids==null) for (const c of panel) {
          const reviewer = people.find(p => c.panel_user_id ? p.user_id === c.panel_user_id : p.id === c.panel_profile_id);
          if (!reviewer) continue;
          const manager = people.find(p => p.id === reviewer.manager_id && p.login_active)?.user_id;
          const hod = headOfDepartment(config, reviewer.department);
          if (manager) recipients.add(manager);
          if (hod) recipients.add(hod);
        }
        const directors = new Set([config.director.userId, ...members.filter(p => p.role === 'director').map(p => p.user_id), ...people.filter(p => p.director && p.login_active).map(p => p.user_id)].filter((id): id is string => !!id));
        const ids = [...new Set([...recipients, ...directors,...leaders])].filter(id => active.has(id));
        const contacts = ids.length ? await client.from('users').select('id,full_name,email,phone').in('id', ids).is('deleted_at', null) : { data: [], error: null };
        if (contacts.error) throw contacts.error;
        const deps = depsFor(org);
        const candidate = person.data.full_name, role = position.data.title;
        const title = 'Interview complete · ' + candidate + ' · ' + role;
        const summary = feedback.notes?.summary || 'No call summary available.';
        const scores = panel.map(c => c.panel_name + ' ' + c.overall + '/5').join(', ');
        const message = [interview.round, scores, summary].filter(Boolean).join(' · ');
        const path = '/' + org + '/recruitment?view=interviews&interview=' + interview.id;
        const url = deps.appUrl + path;
        const ai = feedback.analysis;
        const sections = [['Interview', [candidate, role, interview.round, new Date(interview.at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) + ' IST'].join(' · ')],
        ['Panel scorecards', panel.map(c => [c.panel_name, c.overall + '/5', c.recommendation, Object.entries(c.ratings ?? {}).map(([k, v]) => k + ' ' + v + '/5').join(', '), c.comments].filter(Boolean).join(' · ')).join('\n')],
        ['Call summary', summary],
        ['Discussion notes', feedback.notes?.sections.map(part => [part.topic, ...part.points].join('\n')).join('\n\n')],
        ['Decisions', feedback.notes?.decisions.join('\n')], ['Action points', feedback.notes?.actions.join('\n')], ['Job description', position.data.jd_text || position.data.summary],
        ['AI analysis', [ai?.summary, ...(ai?.answers ?? []).map(a => [a.topic, a.verdict, a.note].filter(Boolean).join(' · ')),
        ...(ai?.concerns ?? []).map(c => c.note), ...(ai?.redFlags ?? []).map(f => f.note), ...(ai?.notCovered ?? []),
        ai?.suggestedNextStep, ...(ai?.nextRoundQuestions ?? [])].filter(Boolean).join('\n') || 'No AI analysis available.']];
        const mail = emailLayout(config.outreach.companyName, title, sections.filter(([, v]) => v).map(([k, v]) => '<h3>' + k + '</h3>' + textHtml(v!)).join(''), [{ url, label: 'View interview in Hiring' }]);
        const failures: unknown[] = [];
        // A retry run (5-minute lease after any failed delivery) used to re-insert every row and collect a duplicate-key
        // error per recipient already handled. Read this interview's deliveries once and only insert the new ones.
        const prior = await client.from('recruitment_report_deliveries').select('user_id,channel,status').eq('interview_id', interview.id);
        if (prior.error) throw prior.error;
        const priorStatus = new Map((prior.data ?? []).map(d => [d.user_id + '|' + d.channel, d.status as string]));
        for (const u of contacts.data ?? []) for (const channel of deliveryChannels) {
          const event = directors.has(u.id) ? 'director_interview_report' : 'scorecard_submitted';
          const leader=leaders.has(u.id);
          if(leader&&waiting)continue;
          const allowed = leader || (permits(rules,u.id,'scorecard_submitted')&&channelEnabled(config.outreach, event, channel));
          const target=leader?leadershipPath(interview.id):path;
          const href=deps.appUrl+target;
          if(leader&&!deps.appUrl)throw Error('Missing interview report application URL');
          if (!allowed || channel === 'email' && !u.email || channel === 'whatsapp' && !parsePhone(u.phone ?? '').key) continue;
          const key = { interview_id: interview.id, user_id: u.id, channel };
          const known = priorStatus.get(u.id + '|' + channel);
          if (known === 'sent' || known === 'sending') continue;
          const start = known ? null : await client.from('recruitment_report_deliveries').insert({ ...key, status: 'sending' });
          if (known || start?.error?.code === '23505') {
            const retry = await client.from('recruitment_report_deliveries').update({ status: 'sending' }).eq('interview_id', interview.id).eq('user_id', u.id).eq('channel', channel).eq('status', 'failed').select('channel').maybeSingle();
            if (retry.error) throw retry.error;
            if (!retry.data) continue;
          } else if (start?.error) throw start.error;
          let failure: unknown = null;
          try {
            if (channel === 'email') await deps.sendEmail(u.email, title, leader ? leadershipEmail(config.outreach.companyName, reportCopy(title, position.data.department, interview.round, panel, feedback.notes?.summary || ai?.summary || ''), href) : mail);
            if (channel === 'app') {
              if (!deps.notifyInApp) throw Error('In-app delivery unavailable');
              await deps.notifyInApp([u.id], { organizationId: org, title, message: message.slice(0, 500), deepLink: target });
            }
            if (channel === 'whatsapp') {
              const sent = await deps.sendWhatsApp?.({
                phone: '91' + parsePhone(u.phone).key, userName: u.full_name, campaignName: process.env.AISENSY_STAFF_INTERVIEW_REPORT_CAMPAIGN || 'hr_staff_interview_report_v1',
                templateParams: reportWhatsAppParams(u.full_name, candidate, role, position.data.department, interview.round, panel, interview.id),
              });
              if (!sent?.success) throw Error(sent?.error || 'WhatsApp delivery failed');
            }
          } catch (e) { failure = e; failures.push(e); }
          const saved = await client.from('recruitment_report_deliveries').update({ status: failure ? 'failed' : 'sent' }).eq('interview_id', interview.id).eq('user_id', u.id).eq('channel', channel);
          if (saved.error) throw saved.error;
          await logDelivery(client,org,interview.candidate_id,channel,u.full_name,title,!failure,interview.position_id);
        }
        if(waiting){
          const delay=Date.now()-Date.parse(interview.status_at)>86400000?3600000:300000;
          const retry=await client.from('recruitment_interviews').update({report_due_at:new Date(Date.now()+delay).toISOString()}).eq('id',interview.id).eq('report_due_at',lease);
          if(retry.error)throw retry.error;
          continue;
        }
        if (failures.length) {
          // A delivery that keeps failing (e.g. a WhatsApp template the provider rejects) used to be retried every
          // 5 minutes forever. Retry less often as the report ages, and stop a day after it became ready; the failed rows
          // stay 'failed', so the report can still be re-sent by hand.
          const readyAt = Math.max(+new Date(interview.status_at), ...panel.map(c => +new Date(c.submitted_at)));
          const age = Date.now() - readyAt;
          const next = age > 24 * 3600000 ? null : new Date(Date.now() + (age < 3600000 ? 5 : age < 6 * 3600000 ? 30 : 120) * 60000).toISOString();
          const later = await client.from('recruitment_interviews').update({ report_due_at: next }).eq('id', interview.id).eq('report_due_at', lease);
          if (later.error) throw later.error;
          console.error('[recruitment] interview report', interview.id, next ? 'retrying at ' + next : 'gave up after 24 h', failures);
          continue;
        }
      }
      const end = await client.from('recruitment_interviews').update({ report_due_at: null }).eq('id', interview.id).eq('report_due_at', lease);
      if (end.error) throw end.error;
    } catch (error) { console.error('[recruitment] interview report', interview.id, error); }
  }
}

export async function lockedInterviewAnalysis(client: SupabaseClient, org: string, user: string, candidate: string) {
  const q = await client.rpc('recruitment_locked_interview_analysis', {
    p_org: org,
    p_user: user,
    p_candidate: candidate,
  });
  if (q.error) throw q.error;
  return (q.data ?? []) as { meeting_id: string; call_id: string }[];
}
