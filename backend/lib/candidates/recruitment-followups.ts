import {loadHrRules,permits,logDelivery} from './hr-routing';
import { channelEnabled } from "./hrms-notifications";
import { assignedRecruiters } from "./assigned-recruiters";
import { workflowEmail, type EmailSettings } from './workflow-email';
import type { SupabaseClient } from "@supabase/supabase-js";

import type { FlowDeps } from "./hiring";
import { allRows } from "./paged-rows";
import { screeningReviews } from "./screening-review";
import { overdueInterviewRounds, type PlannedInterview } from "./interview-plan";
import { loadStages } from "./stages";
import { eligibleCandidateIds } from "./candidate-consent";
import { headOfDepartment, loadRecruitmentConfig } from "./requisitions";
import { escapeReviewText as esc } from "./review-page";
import { hasJobPosting, postingDeadlineReached } from "./sourcing";
import { DAY, indiaDay, indiaDayStart, indiaWeekday, indiaWeekStart, workingDaysBetween, workingHoursBetween } from "./workdays";

const NOTICES = "recruitment_followup_notices";
const PAGE_SIZE = 200;
const HOUR = DAY / 24;
const SHORTLISTED = ["shortlisted", "l1_pending"];
const SELECTION = ["final_select"];
const NEW = ["sourced", "screening", "screening_pending"];
const AFTER_INTERVIEWS = ["pending_approval", "approval_granted", "salary_pending", "salary_completed", "offer", "joined"];

export const startsDecisionFollowup = (stage: string) => SHORTLISTED.includes(stage) || SELECTION.includes(stage);

interface PositionRow {
  id: string; organization_id: string; title: string; department: string | null;
  recruiter_ids: string[]; recruiter_id: string | null; created_at: string; target_days: number; interview_rounds: string[];
}
interface CandidateRow {
  id: string; position_id: string; stage: string; stage_changed_at: string; full_name: string;
  current_designation: string | null; current_organization: string | null; location: string | null; relevant_exp_months: number | null;
  received_at: string; screening_answered: boolean; booked: boolean; completed_at: string | null; has_offer: boolean;
  scorecards: { round: string | null; average: number | null; count: number }[] | null;
}
interface Notice { key: string; recipients: (string | null)[]; subject: string; lines: string[]; view: string; positionId?: string; memberId?: string }

function hiringRequest(client: SupabaseClient, orgId: string, positionId: string) {
  return client.from("recruitment_requisitions").select("raised_by, decided_at")
    .eq("organization_id", orgId).eq("position_id", positionId).eq("status", "approved")
    .is("deleted_at", null).order("created_at", { ascending: false }).limit(1).maybeSingle();
}

function decisionLines(member: CandidateRow, shortlisted: boolean): string[] {
  if (shortlisted) {
    const profile = [member.current_designation, member.current_organization, member.location,
      member.relevant_exp_months === null ? null : `${member.relevant_exp_months} months of relevant experience`].filter(Boolean).join(" · ");
    return [...(profile ? [profile] : []), "Review the candidate and confirm the interview with the recruiter."];
  }
  return ["Review the completed interview scorecards and confirm the selection decision with the recruiter.",
    ...(member.scorecards ?? []).map(card => `${card.round ?? "Interview"} · ${card.count} scorecard(s) · ${card.average === null ? "unrated" : `${card.average}/5`}`)];
}

export async function decisionFollowupSummary(client: SupabaseClient, orgId: string, memberId: string, userId: string) {
  const [candidate, membership] = await Promise.all([
    client.from("recruitment_followup_candidates").select("*").eq("organization_id", orgId).eq("id", memberId).maybeSingle(),
    client.from("organization_memberships").select("user_id, is_active").eq("organization_id", orgId).eq("user_id", userId),
  ]);
  if (candidate.error) throw candidate.error;
  if (membership.error) throw membership.error;
  const member = candidate.data as CandidateRow | null;
  if (!member || member.has_offer || !membership.data?.some(m => m.is_active !== false)) return null;
  const shortlisted = SHORTLISTED.includes(member.stage) && !member.booked;
  if (!shortlisted && !(SELECTION.includes(member.stage) && member.completed_at)) return null;
  const [position, request, config] = await Promise.all([
    client.from("candidate_positions").select("title, department, recruiter_ids, recruiter_id").eq("organization_id", orgId)
      .eq("id", member.position_id).eq("status", "open").is("deleted_at", null).maybeSingle(),
    hiringRequest(client, orgId, member.position_id),
    loadRecruitmentConfig(client, orgId),
  ]);
  if (position.error) throw position.error;
  if (request.error) throw request.error;
  if (!position.data) return null;
  const recipients = [request.data?.raised_by, ...assignedRecruiters(position.data),
    ...(shortlisted ? [headOfDepartment(config, position.data.department)] : [config.hrHead.userId, config.hrHead.backupUserId])];
  if (!recipients.includes(userId)) return null;
  return { title: `${shortlisted ? "Shortlist review" : "Final selection decision"} · ${member.full_name}`, role: position.data.title as string,
    lines: decisionLines(member, shortlisted) };
}

export async function organisationsWithRecruitmentFollowups(client: SupabaseClient): Promise<string[]> {
  const rows = await allRows<{ organization_id: string }>((from, to) => client.from("candidate_positions")
    .select("organization_id").eq("status", "open").is("deleted_at", null).order("id").range(from, to));
  return [...new Set(rows.map(r => r.organization_id))];
}

async function deliver(
  client: SupabaseClient, orgId: string, deps: Pick<FlowDeps, "appUrl" | "sendEmail" | "notifyInApp">,
  settings: EmailSettings, notice: Notice, recipientId: string, email: string, now: Date,
): Promise<boolean> {
  const event = 'followup_' + notice.key.split('/')[0].replaceAll('-', '_');
  if(!permits(await loadHrRules(client,orgId),recipientId,event))return false;
  const emailEnabled = !!email && channelEnabled(settings,event,'email');
  const appEnabled = !!deps.notifyInApp && channelEnabled(settings,event,'app');
  if (!emailEnabled && !appEnabled) return false;
  const key = { organization_id: orgId, notice_key: notice.key, recipient_id: recipientId };
  const claimedAt = now.toISOString();
  const { error } = await client.from(NOTICES).insert({ ...key, claimed_at: claimedAt });
  if (error?.code === "23505") {
    const stale = new Date(+now - 15 * 60_000).toISOString();
    const claim = await client.from(NOTICES).update({ claimed_at: claimedAt })
      .eq("organization_id", orgId).eq("notice_key", notice.key).eq("recipient_id", recipientId)
      .is("sent_at", null).lt("claimed_at", stale).select("recipient_id");
    if (claim.error) throw claim.error;
    if (!claim.data?.length) return false;
  } else if (error) {
    throw error;
  }
  const params = new URLSearchParams({ view: notice.view });
  if (notice.positionId) params.set("position", notice.positionId);
  const path = notice.memberId ? `/api/recruitment/followups/${orgId}/${notice.memberId}` : `/${orgId}/recruitment?${params}`;
  const href = `${deps.appUrl.replace(/\/$/, "")}${path}`;
  const html = `<p>${esc(notice.subject)}</p><ul>${notice.lines.map(line => `<li>${esc(line)}</li>`).join("")}</ul><p><a href="${esc(href)}">${notice.memberId ? "View candidate summary" : "Open Recruitment"}</a></p>`;
  const candidate=notice.memberId?(await client.from('candidate_position_members').select('candidate_id').eq('organization_id',orgId).eq('id',notice.memberId).maybeSingle()).data?.candidate_id:null;
  let channel='email';
  try {
    if (emailEnabled) {
      const mail = workflowEmail(settings, event, notice.subject, html, {url:href,label:'Open recruitment'});
      await deps.sendEmail(email, mail.subject, mail.html);
      if(candidate)await logDelivery(client,orgId,candidate,channel,email,notice.subject,true);
    }
    channel='app';
    if (appEnabled) await deps.notifyInApp?.([recipientId],{organizationId:orgId,title:notice.subject,message:notice.lines.join(" · ")});
    if(candidate&&appEnabled)await logDelivery(client,orgId,candidate,channel,email||recipientId,notice.subject,true);
  } catch (failure) {
    if(candidate)await logDelivery(client,orgId,candidate,channel,email||recipientId,notice.subject,false);
    const release = await client.from(NOTICES).delete()
      .eq("organization_id", orgId).eq("notice_key", notice.key).eq("recipient_id", recipientId)
      .eq("claimed_at", claimedAt).is("sent_at", null);
    if (release.error) throw release.error;
    console.error("[candidates] recruitment follow-up email failed", failure);
    return false;
  }
  const sent = await client.from(NOTICES).update({ sent_at: new Date().toISOString() })
    .eq("organization_id", orgId).eq("notice_key", notice.key).eq("recipient_id", recipientId).eq("claimed_at", claimedAt);
  if (sent.error) throw sent.error;
  return true;
}

export async function runRecruitmentFollowups(
  client: SupabaseClient, orgId: string, deps: Pick<FlowDeps, "appUrl" | "sendEmail" | "notifyInApp">,
  now = new Date(), only?: { positionId: string; memberId: string }, deadline = Infinity,
): Promise<number> {
  if (indiaWeekday(now) === 0) return 0;
  const positions = await allRows<PositionRow>((from, to) => {
    let q = client.from("candidate_positions").select("id, organization_id, title, department, recruiter_ids, recruiter_id, created_at, target_days, interview_rounds")
      .eq("organization_id", orgId).eq("status", "open").is("deleted_at", null);
    if (only) q = q.eq("id", only.positionId);
    return q.order("id").range(from, to);
  });
  if (!positions.length) return 0;
  const config = await loadRecruitmentConfig(client, orgId);
  const { stages: configuredStages } = await loadStages(client, orgId);
  if (config.outreach.holidays.includes(indiaDay(now))) return 0;
  const limits = config.outreach.deadlines;
  const heads = [config.hrHead.userId, config.hrHead.backupUserId];
  const directors = [config.director.userId, config.director.backupUserId];
  const notices: Notice[] = [];
  const ageing: string[] = [];
  const digest = new Map<string, string[]>();
  const todayStart = indiaDayStart(now);
  const digestDue = !only && +now >= todayStart + 9 * HOUR;
  const addTask = (id: string | null, task: string) => {
    if (id && digestDue) digest.set(id, [...(digest.get(id) ?? []), task]);
  };

  for (const position of positions) {
    if (Date.now() >= deadline) return 0;
    const { id, title, recruiter_id: recruiter } = position;
    const recruiters = assignedRecruiters(position);
    const addRecruiterTask = (task: string) => recruiters.forEach(id => addTask(id, task));
    const age = workingDaysBetween(new Date(position.created_at), now, config.outreach.holidays);
    if (!only && age > position.target_days) ageing.push(`${title} · ${age} working days open (target ${position.target_days})`);
    if (!only && age >= limits.vacancyEscalation) notices.push({
      key: `ageing-director/${id}`, recipients: directors, subject: `Vacancy open for ${limits.vacancyEscalation} working days: ${title}`,
      lines: [`${age} working days open. Review the position and agree the next action.`], view: "dashboard",
    });

    const stages = [...new Set([...NEW, "screening_pending", ...SHORTLISTED, ...SELECTION])];
    const [members, request, interviews, profiles, reviews] = await Promise.all([
      allRows<CandidateRow>((from, to) => {
        let q = client.from("recruitment_followup_candidates").select("*").eq("organization_id", orgId)
          .eq("position_id", id).in("stage", stages);
        if (only) q = q.eq("id", only.memberId);
        return q.order("id").range(from, to);
      }),
      hiringRequest(client, orgId, id),
      digestDue && recruiter ? allRows<{ round: string | null; at: string }>((from, to) => client.from("recruitment_interviews")
        .select("round, at").eq("organization_id", orgId).eq("position_id", id).eq("status", "scheduled")
        .gte("at", new Date(todayStart).toISOString()).lt("at", new Date(todayStart + DAY).toISOString()).order("at").order("id").range(from, to)) : [],
      !only && recruiter && workingHoursBetween(new Date(position.created_at), now, config.outreach.holidays) >= limits.firstProfiles * 24
        ? client.from("recruitment_followup_candidates").select("id").eq("organization_id", orgId).eq("position_id", id).limit(5)
        : null,
      screeningReviews(client, orgId, id),
    ]);
    if (request.error) throw request.error;
    const approvedAt = request.data?.decided_at as string | null | undefined;
    if (!only && approvedAt && postingDeadlineReached(approvedAt, now, limits.jdPosting, config.outreach.holidays)
      && await hasJobPosting(client, orgId, id, approvedAt) === false) {
      const task = `${title} · JD posting overdue`;
      addRecruiterTask(task);
      notices.push({ key: `jd-posting/${id}/${new Date(approvedAt).toISOString()}`, recipients: recruiters.length ? recruiters : heads,
        subject: `JD posting overdue: ${title}`, lines: [`Post the job and record the channel and date. Target is ${limits.jdPosting} working days from approval.`],
        view: "pipeline", positionId: id });
    }
    if (profiles?.error) throw profiles.error;
    if (profiles?.data && profiles.data.length < 5) {
      const task = `${title} · ${profiles.data.length} of the first 5 candidate profiles added`;
      addRecruiterTask(task);
      notices.push({ key: `first-profiles/${id}`, recipients: recruiters, subject: `First five profiles overdue: ${title}`,
        lines: [task, `Target is ${limits.firstProfiles} working days from opening.`], view: "pipeline", positionId: id });
    }
    const manager = (request.data?.raised_by as string | null | undefined) ?? null;
    const hod = headOfDepartment(config, position.department);
    if (!only && position.interview_rounds?.length) {
      const [roundMembers, roundInterviews, offered] = await Promise.all([
        allRows<{ id: string; candidate_id: string; stage: string; stage_changed_at: string }>((from, to) => client.from("candidate_position_members")
          .select("id, candidate_id, stage, stage_changed_at").eq("organization_id", orgId).eq("position_id", id).is("deleted_at", null).order("id").range(from, to)),
        allRows<PlannedInterview & { candidate_id: string }>((from, to) => client.from("recruitment_interviews").select("id, candidate_id, round, status, at, status_at")
          .eq("organization_id", orgId).eq("position_id", id).order("id").range(from, to)),
        allRows<{ candidate_id: string }>((from, to) => client.from("recruitment_offers").select("id, candidate_id")
          .eq("organization_id", orgId).eq("position_id", id).order("id").range(from, to)),
      ]);
      const eligible = await eligibleCandidateIds(client, orgId, roundMembers.map(m => m.candidate_id));
      for (const member of roundMembers) {
        if (!eligible.has(member.candidate_id) || offered.some(o => o.candidate_id === member.candidate_id)) continue;
        if (configuredStages.find(s => s.key === member.stage)?.kind !== "progress" || NEW.includes(member.stage) || AFTER_INTERVIEWS.includes(member.stage) || member.stage === "screening_pending") continue;
        for (const due of overdueInterviewRounds(position.interview_rounds, roundInterviews.filter(i => i.candidate_id === member.candidate_id), member.stage_changed_at, now, limits.shortlist, config.outreach.holidays)) {
          notices.push({ key: `round-scheduling/${member.id}/${due.round}/${due.since}`, recipients: recruiters.length ? recruiters : heads,
            subject: `Interview round scheduling overdue: ${title} · ${due.round}`, lines: [`Schedule ${due.round} within ${limits.shortlist} working days of the previous round completing (or the candidate entering interviews).`], view: "pipeline", positionId: id });
          addRecruiterTask(`${title} · schedule ${due.round}`);
        }
      }
    }
    for (const interview of interviews) {
      const at = new Date(interview.at).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" });
      addRecruiterTask(`${title} · ${interview.round ?? "Interview"} today at ${at}`);
    }
    for (const member of members) {
      const label = `${member.full_name} · ${title}`;
      if (member.has_offer) continue;
      if (!startsDecisionFollowup(member.stage) && (NEW.includes(member.stage) || member.stage === "screening_pending")) {
        if (only || reviews.has(member.id)) continue;
        const days = Math.floor(workingHoursBetween(new Date(member.received_at), now, config.outreach.holidays) / 24);
        if (days < limits.screening) continue;
        const step = Math.min(days - limits.screening, 2);
        addRecruiterTask(`Screen ${label} · waiting ${days} working days`);
        notices.push({
          key: `screening/${member.id}/${step}`, recipients: step === 2 ? heads : recruiters,
          subject: `Screening overdue: ${label}`, lines: [`Waiting ${days} working days for screening.`],
          view: "pipeline", positionId: id,
        });
      } else {
        const shortlisted = SHORTLISTED.includes(member.stage) && !member.booked;
        const final = SELECTION.includes(member.stage) && member.completed_at;
        if (!shortlisted && !final) continue;
        const changedAt = Date.parse(member.stage_changed_at);
        const since = new Date(shortlisted ? changedAt : Math.max(changedAt, Date.parse(member.completed_at!)));
        const age = Math.floor(workingHoursBetween(since, now, config.outreach.holidays) / 24);
        const escalation = shortlisted ? limits.shortlist : limits.selection + 1;
        const step = age >= escalation ? 3 : age >= (shortlisted ? escalation - 1 : limits.selection) ? 2 : age >= 1 ? 1 : 0;
        const subject = shortlisted ? `Shortlist review: ${label}` : `Final selection decision: ${label}`;
        addRecruiterTask(`${label} · waiting for ${shortlisted ? "shortlist review" : "final decision"}`);
        notices.push({
          key: `${shortlisted ? "shortlist" : "selection"}/${member.id}/${since.toISOString()}/${step}`,
          recipients: step === 3 ? (shortlisted ? [hod] : heads) : [manager],
          subject: step >= 3 ? `Escalation · ${subject}` : step ? `Reminder · ${subject}` : subject,
          lines: decisionLines(member, shortlisted), view: "pipeline", memberId: member.id,
        });
      }
    }
  }

  if (digestDue && ageing.length) notices.push({
    key: `ageing-weekly/${indiaDay(indiaWeekStart(now))}`, recipients: heads, subject: "Weekly recruitment digest · ageing vacancies",
    lines: ageing, view: "dashboard",
  });
  for (const [recruiter, lines] of digest) notices.push({
    key: `recruiter-daily/${indiaDay(now)}`, recipients: [recruiter], subject: "Recruitment tasks today", lines, view: "dashboard",
  });

  const recipients = [...new Set(notices.flatMap(n => n.recipients).filter((id): id is string => Boolean(id)))];
  const emails = new Map<string, string>();
  for (let i = 0; i < recipients.length; i += PAGE_SIZE) {
    const batch = recipients.slice(i, i + PAGE_SIZE);
    const [membership, users] = await Promise.all([
      client.from("organization_memberships").select("user_id, is_active").eq("organization_id", orgId).in("user_id", batch),
      client.from("users").select("id, email").in("id", batch),
    ]);
    if (membership.error) throw membership.error;
    if (users.error) throw users.error;
    const active = new Set((membership.data ?? []).filter(m => m.is_active !== false).map(m => m.user_id));
    for (const user of users.data ?? []) if (active.has(user.id)) emails.set(user.id, user.email ?? "");
  }
  const sentBefore = new Set<string>();
  const keys = notices.filter(n => n.recipients.some(id => id && emails.has(id))).map(n => n.key);
  for (let i = 0; i < keys.length; i += 50) {
    const pending = await allRows<{ notice_key: string; recipient_id: string }>((from, to) => client.from(NOTICES)
      .select("notice_key, recipient_id").eq("organization_id", orgId).in("notice_key", keys.slice(i, i + 50))
      .not("sent_at", "is", null).order("notice_key").order("recipient_id").range(from, to));
    for (const n of pending) sentBefore.add(`${n.notice_key}/${n.recipient_id}`);
  }
  let sent = 0;
  for (const notice of notices) {
    for (const person of new Set(notice.recipients)) {
      if (Date.now() >= deadline) return sent;
      const email = person && emails.get(person);
      if (person && typeof email === "string" && !sentBefore.has(`${notice.key}/${person}`) && await deliver(client, orgId, deps, config.outreach, notice, person, email, now)) sent += 1;
    }
  }
  return sent;
}
