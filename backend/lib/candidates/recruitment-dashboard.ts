import { assignedRecruiters } from "./assigned-recruiters";
/**
 * The recruitment dashboard (owner 2026-11-21; spec "Dashboard views": Today for the recruiter, Roles for the HR Head
 * and Director, Funnel for the HR Head). Counts come straight from the records, so they match them exactly (scenario 25).
 *   Today  : interviews today (India time), scorecards still empty after their interview, people waiting over 2 days in
 *            the early rounds, offers waiting for an answer or an approval.
 *   Roles  : open positions with age against the target, recruiter, people in the pipeline and the next action; ageing
 *            roles first (A21).
 *   Funnel : people per board column across the open positions, with how many were rejected in each.
 *   Metrics (owner 2026-11-24, the last 90 days): time to fill, offer acceptance, rejection reasons, approval
 *            turnaround (hiring requests and offers), and each recruiter's load.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { canActAtApprovalLevel, type CandidateRoleFacts } from "./access";
import { namesOf } from "./actions";
import { listPositions, memberScores } from "./positions";
import { allRows } from "./paged-rows";
import { screeningReviews } from "./screening-review";
import { loadRecruitmentConfig } from "./requisitions";
import { recruitmentReport } from "./recruitment-report";
import { boardColumns, findStage } from "./stage-list";
import { loadStages } from "./stages";
import { CandidateActionError, getRecordRows, toRecord } from "./records";
import type { CalendarInterview, InterviewStatus, OfferStatus, RecruitmentDashboard, Stage } from "./types";
import { indiaDay, indiaDayStart, workingDaysBetween, workingHoursBetween } from "./workdays";

import {emailAlerts} from './email-alerts';

const DAY = 86_400_000;

/** Splits a list into batches of `size`, in order. */
const chunk = <T,>(items: T[], size: number): T[][] => Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, i * size + size));

/** How long each step of the dashboard took, in ms (Server-Timing on the dashboard route). */
export type DashboardTimings = Record<string, number>;

/** Active work must refer to a live application; archiving keeps its interview history, not its tasks. */
async function liveEntries<T extends {candidate_id:string;application_id?:string|null;position_id?:string|null}>(client:SupabaseClient,orgId:string,rows:T[]):Promise<T[]> {
  const candidates=[...new Set(rows.map(r=>r.candidate_id))], records=new Set<string>(), people=new Set<string>(), positions=new Set<string>();
  const ids=[...new Set(rows.flatMap(r=>r.position_id?[r.position_id]:[]))];
  // Every batch is its own query, so they run together instead of one after another.
  await Promise.all([
    ...chunk(candidates,200).map(async batch=>{
      const live=await allRows<{id:string;candidate_id:string}>((a,b)=>client.from('candidate_filter_records').select('id,candidate_id').eq('organization_id',orgId).in('candidate_id',batch).eq('sheet_live',true).is('deleted_at',null).eq('blacklisted',false).order('id').range(a,b));
      for(const r of live){records.add(r.id);people.add(r.candidate_id);}
    }),
    ...chunk(ids,200).map(async batch=>{
      const result=await client.from('candidate_positions').select('id').eq('organization_id',orgId).in('id',batch).is('deleted_at',null);
      if(result.error)throw result.error;for(const r of result.data??[])positions.add(r.id);
    }),
  ]);
  return rows.filter(r=>(r.application_id?records.has(r.application_id):people.has(r.candidate_id)) && (!r.position_id||positions.has(r.position_id)));
}

export async function recruitmentDashboard(client: SupabaseClient, orgId: string, now = new Date(), includeSpotlight = false, viewer?:{userId:string;roles:CandidateRoleFacts}, workOnly = false, timings?: DashboardTimings): Promise<RecruitmentDashboard> {
  const startedAt = Date.now();
  const time = <T,>(label: string, work: PromiseLike<T>): Promise<T> => {
    const t = Date.now();
    return Promise.resolve(work).finally(() => { if (timings) timings[label] = Date.now() - t; });
  };
  // The 90-day report and the email alerts need nothing worked out below, so they start now and run alongside the rest.
  const reportWork = workOnly ? Promise.resolve(undefined) : time("report", recruitmentReport(client, orgId, new Date(+now - 90 * DAY), now)).catch(error => {
    console.error("[candidates] dashboard metrics failed", error);
    return undefined;
  });
  const mailWork = time("emails", emailAlerts(client, orgId, now)).then(value => ({ value }), (error: unknown) => ({ error }));
  const month=indiaDay(now).slice(0,7);
  const [{ stages }, positions, config, approved, total, added] = await Promise.all([
    time("stages", loadStages(client, orgId)), time("positions", listPositions(client, orgId, "open", true, undefined, includeSpotlight)), time("config", loadRecruitmentConfig(client, orgId)),
    workOnly ? [] : time("requisitions", allRows<{position_id:string;decided_at:string}>((a,b)=>client.from('recruitment_requisitions').select('id,position_id,decided_at').eq('organization_id',orgId).eq('status','approved').is('deleted_at',null).not('position_id','is',null).order('id').range(a,b))),
    workOnly ? null : time("count total", client.from('candidates').select('id',{count:'exact',head:true}).eq('organization_id',orgId).is('removed_at',null).is('merged_into',null)),
    workOnly ? null : time("count month", client.from('candidates').select('id',{count:'exact',head:true}).eq('organization_id',orgId).is('removed_at',null).is('merged_into',null).gte('created_at',`${month}-01T00:00:00+05:30`).lte('created_at',now.toISOString())),
  ]);
  const approvedAt=new Map(approved.map(r=>[r.position_id,r.decided_at]));
  if(total?.error || added?.error)throw total?.error??added?.error;
  const columns = boardColumns(stages, () => true);
  const columnOf = new Map(columns.flatMap((c, i) => c.stages.map((s) => [s.key, i] as const)));
  const byId = new Map(positions.map(p => [p.id, p]));
  const titleOf = new Map(positions.map((p) => [p.id, p.title]));
  const positionIds = positions.filter(p => !workOnly || !viewer || p.recruiterIds?.includes(viewer.userId)).map(p => p.id);

  // Today in India: midnight to midnight IST.
  const ist = new Date(now.getTime() + 5.5 * 3_600_000);
  const start = new Date(indiaDayStart(now));
  const end = new Date(start.getTime() + DAY);
  const weekStart = start.getTime() - ((ist.getUTCDay() + 6) % 7) * DAY;

  type MemberRow = { id: string; candidate_id: string; position_id: string; application_id: string | null; stage: Stage; stage_changed_at: string; added_at: string; remark: string | null };
  const [ivs, cards, rawMembers, offers, reviews] = await Promise.all([
    time("week interviews", client.from("recruitment_interviews").select("id, candidate_id, application_id, position_id, interviewer_ids, round, at, mode, status").eq("organization_id", orgId).gte("at", new Date(weekStart).toISOString()).lt("at", new Date(weekStart + 7 * DAY).toISOString()).neq("status", "cancelled").order("at")),
    time("open scorecards", (async()=>({data:await allRows<{id:string;dashboard_dismissed_by:string|null;interview_id:string;panel_user_id:string|null;panel_profile_id:string|null;panel_name:string|null}>((a,b)=>client.from('recruitment_scorecards').select('id,dashboard_dismissed_by,interview_id,panel_user_id,panel_profile_id,panel_name').eq('organization_id',orgId).is('submitted_at',null).order('id').range(a,b)),error:null}))()),
    time("members", Promise.all(chunk(positionIds, 100).map(batch => allRows<MemberRow>((from, to) =>
        client.from("candidate_position_members").select("id, candidate_id, position_id, application_id, stage, stage_changed_at, added_at, remark")
          .eq("organization_id", orgId).in("position_id", batch).is("deleted_at", null).order("id").range(from, to)))).then(batches => batches.flat())),
    time("offers", client.from("recruitment_offers").select("id, candidate_id, application_id, position_id, status, current_level, current_approver_id, created_by, approval_submitted_by, level_entered_at, released_at, created_at, joining_date").eq("organization_id", orgId).in("status", includeSpotlight ? ["pending", "released", "accepted"] : ["pending", "released"]).order("created_at", { ascending: false })),
    time("screening reviews", screeningReviews(client, orgId)),
  ]);
  if(ivs.error || cards.error || offers.error)throw ivs.error??cards.error??offers.error;
  const cardRows = cards.data ?? [];
  type CardInterview = {id:string;candidate_id:string;application_id:string|null;position_id:string|null;interviewer_ids:string[];round:string|null;at:string;status:InterviewStatus};
  const pendingInterviews=[...new Set(cardRows.map(c=>c.interview_id))];
  // These four only need the rows loaded above, so they run together.
  const [memberRows, weekRows, offersInPlay, cardInterviews] = await Promise.all([
    time("live members", liveEntries(client,orgId,rawMembers)),
    time("live week", liveEntries(client,orgId,(ivs.data ?? []) as { id: string; candidate_id: string; application_id:string|null; interviewer_ids:string[]; position_id: string | null; round: string | null; at: string; mode: string | null; status: InterviewStatus }[])),
    time("live offers", liveEntries(client,orgId,(offers.data ?? []) as { id: string; candidate_id: string; application_id:string|null; position_id: string | null; current_level:string|null; current_approver_id:string|null; created_by:string|null; approval_submitted_by:string|null; status: OfferStatus; level_entered_at: string | null; released_at: string | null; created_at: string; joining_date: string | null }[])),
    time("scorecard interviews", Promise.all(chunk(pendingInterviews, 200).map(async batch => {
      const result=await client.from('recruitment_interviews').select('id,candidate_id,application_id,position_id,interviewer_ids,round,at,status').eq('organization_id',orgId).in('id',batch).or(`at.lt.${now.toISOString()},status.eq.done`);
      if(result.error)throw result.error;
      return (result.data ?? []) as CardInterview[];
    })).then(batches => batches.flat())),
  ]);
  const ivRows = weekRows.filter(iv => { const at = Date.parse(iv.at); return at >= start.getTime() && at < end.getTime(); });
  const interviewWeek = Array.from({ length: 7 }, (_, i) => {
    const day = weekStart + i * DAY;
    return { date: new Date(day + 5.5 * 3_600_000).toISOString().slice(0, 10), count: weekRows.filter(iv => Math.floor((Date.parse(iv.at) - day) / DAY) === 0).length };
  });
  const offerRows = offersInPlay.filter(o => o.status !== "accepted");
  const early = memberRows.filter((m) => {
    const s = findStage(stages, m.stage);
    return !reviews.has(m.id) && s?.kind === "progress" && (columnOf.get(m.stage) ?? 99) < 2
      && workingHoursBetween(new Date(m.stage_changed_at), now, config.outreach.holidays) >= config.outreach.deadlines.screening * 24;
  });

  const active = memberRows.filter(m => findStage(stages, m.stage)?.kind === "progress");
  const loadSpotlight = async (): Promise<RecruitmentDashboard["spotlight"]> => {
    // shortcut: show 12 recent applications, add paginated scoring if the hub needs a full ranking.
    const recent = active.filter(m => m.application_id).sort((a, b) => +new Date(b.stage_changed_at) - +new Date(a.stage_changed_at) || a.candidate_id.localeCompare(b.candidate_id));
    const seen = new Set<string>();
    const selected = recent.filter(m => {
      if (seen.has(m.candidate_id)) return false;
      seen.add(m.candidate_id);
      return true;
    }).slice(0, 12);
    const [records, ...scores] = await Promise.all([
      getRecordRows(client, orgId, selected.map(m => m.application_id!)),
      ...[...new Set(selected.map(m => m.position_id))].map(async positionId => [positionId, await memberScores(client, orgId, positionId, selected.filter(m => m.position_id === positionId).map(m => m.candidate_id))] as const),
    ]);
    const byPosition = new Map(scores);
    const byApplication = new Map(records.filter(r => !r.deleted_at).map(r => [r.id, toRecord(r)]));
    return selected.flatMap(m => {
      const record = byApplication.get(m.application_id!);
      const position = byId.get(m.position_id);
      if (!record || !position) return [];
      const score = byPosition.get(m.position_id)?.get(m.candidate_id) ?? null;
      return [{ record, position, column: columns[columnOf.get(m.stage) ?? -1]?.name ?? m.stage, member: {
        id: m.id, positionId: m.position_id, candidateId: m.candidate_id, applicationId: m.application_id, stage: m.stage,
        stageChangedAt: m.stage_changed_at, stageChangedByName: null, addedAt: m.added_at, remark: m.remark, record: null, score,
      } }];
    }).sort((a, b) => (b.member.score?.overall ?? -1) - (a.member.score?.overall ?? -1));
  };
  const ids = [...new Set([...ivRows.map((r) => r.candidate_id), ...cardInterviews.map((r) => r.candidate_id), ...early.map((m) => m.candidate_id), ...offersInPlay.map((o) => o.candidate_id)])];
  // None of these depend on each other, so they run together.
  const [reviewerNames, panelCards, nameBatches, liveCardInterviews, sources, spotlight] = await Promise.all([
    time("reviewer names", namesOf(client,[...new Set([...weekRows.flatMap(iv=>iv.interviewer_ids),...cardRows.flatMap(card=>card.panel_user_id?[card.panel_user_id]:[])])])),
    weekRows.length ? time("week panel", client.from('recruitment_scorecards').select('interview_id,panel_user_id,panel_profile_id,panel_name').eq('organization_id',orgId).in('interview_id',weekRows.map(r=>r.id))) : Promise.resolve(null),
    time("candidate names", Promise.all(chunk(ids, 200).map(async batch => {
      const { data } = await client.from("candidates").select("id, full_name").in("id", batch);
      return (data ?? []) as { id: string; full_name: string }[];
    }))),
    time("live scorecard interviews", liveEntries(client,orgId,cardInterviews)),
    workOnly ? Promise.resolve([]) : time("sources", pipelineSources(client, orgId, [...new Set(memberRows.map(m => m.candidate_id))])).catch(error => {
      console.error("[candidates] dashboard sources failed", error);
      return [];
    }),
    includeSpotlight ? time("spotlight", loadSpotlight()) : Promise.resolve(undefined),
  ]);
  const panel=new Map<string,string[]>();
  if(panelCards){
    if(panelCards.error)throw panelCards.error;
    for(const card of panelCards.data??[])if(card.panel_name&&weekRows.some(iv=>iv.id===card.interview_id&&iv.interviewer_ids.includes(card.panel_user_id ?? card.panel_profile_id)))panel.set(card.interview_id,[...(panel.get(card.interview_id)??[]),card.panel_name]);
  }
  for(const iv of weekRows)if(iv.interviewer_ids.every(id=>reviewerNames.has(id)))panel.set(iv.id,iv.interviewer_ids.map(id=>reviewerNames.get(id)??'Interviewer'));
  const names = new Map<string, string>(nameBatches.flat().map(p => [p.id, p.full_name]));
  const name = (id: string) => names.get(id) ?? "Candidate";
  const days = (v: string | null) => v ? Math.floor(workingHoursBetween(new Date(v), now, config.outreach.holidays) / 24) : 0;
  const summarizeOffer = (o: typeof offerRows[number]) => ({
    id: o.id, candidateName: name(o.candidate_id), positionTitle: o.position_id ? titleOf.get(o.position_id) ?? null : null,
    status: o.status, days: days(o.status === "pending" ? o.level_entered_at : o.released_at),
  });
  const pastInterview = new Map(liveCardInterviews.filter((r) => r.status !== "cancelled" && r.status !== "no_show").map((r) => [r.id, r]));

  const inPipeline = (positionId: string) => memberRows.filter((m) => m.position_id === positionId && findStage(stages, m.stage)?.kind !== "rejected").length;
  const isRejected = (stage: string) => findStage(stages, stage)?.kind === "rejected";
  const recentDays = (dates: string[]) => {
    const buckets = new Array<number>(7).fill(0);
    for (const date of dates) {
      const i = Math.floor((+new Date(date) - start.getTime()) / DAY) + 6;
      if (i >= 0 && i < buckets.length) buckets[i]++;
    }
    return buckets;
  };
  const roles = positions.filter(p=>approvedAt.has(p.id)).map((p) => {
    const n = inPipeline(p.id);
    const daysOpen = workingDaysBetween(new Date(approvedAt.get(p.id)!), now, config.outreach.holidays);
    const ageing = daysOpen > p.targetDays;
    const nextAction = !p.recruiterId ? "Assign a recruiter" : n === 0 ? "Source candidates (search the database first)" : offerRows.some((o) => o.position_id === p.id) ? "Follow up the offer" : "Move the pipeline on";
    const mine = memberRows.filter((m) => m.position_id === p.id);
    const inColumn = (rejected: boolean) => columns.map((_, i) => mine.filter((m) => columnOf.get(m.stage) === i && isRejected(m.stage) === rejected).length);
    return { id: p.id, title: p.title, location: p.location, recruiterName: p.recruiterName, daysOpen, targetDays: p.targetDays, ageing, inPipeline: n, nextAction, byColumn: inColumn(false), rejectedByColumn: inColumn(true) };
  }).sort((a, b) => Number(b.ageing) - Number(a.ageing) || b.daysOpen - a.daysOpen);

  const funnel = workOnly ? [] : columns.map((c) => ({
    column: c.name,
    count: memberRows.filter((m) => c.stages.some((s) => s.key === m.stage && s.kind !== "rejected")).length,
    rejected: memberRows.filter((m) => c.stages.some((s) => s.key === m.stage && s.kind === "rejected")).length,
  }));

  const [report, mailResult] = await Promise.all([reportWork, mailWork]);
  if ("error" in mailResult) {
    if (workOnly) throw mailResult.error;
    console.error("[candidates] dashboard email alerts failed", mailResult.error);
  }
  const mail = "value" in mailResult ? mailResult.value : [];
  if (timings) timings.total = Date.now() - startedAt;

  const dashboard:RecruitmentDashboard = {
    database:workOnly?undefined:{total:total?.count??0,addedThisMonth:added?.count??0},
    activeCandidates: new Set(active.map(m => m.candidate_id)).size,
    interviewWeek,
    activity: includeSpotlight ? {
      openings: recentDays(positions.map(p => p.createdAt)),
      candidateMoves: recentDays(active.map(m => m.stage_changed_at)),
      offers: recentDays(offerRows.map(o => o.created_at)),
    } : undefined,
    spotlight,
    offersInPlay: includeSpotlight ? offersInPlay.map(o => ({ ...summarizeOffer(o), joiningDate: o.joining_date ? new Date(o.joining_date).toISOString().slice(0, 10) : null })) : undefined,
    metrics: report?.metrics,
    conversion: report?.funnel,
    conversionRoles: report?.positions,
    today: {
      interviews: ivRows.map((r) => ({ panel:panel.get(r.id)??[], id: r.id, candidateName: name(r.candidate_id), round: r.round, positionTitle: r.position_id ? titleOf.get(r.position_id) ?? null : null, at: r.at, mode: r.mode, status: r.status })),
      scorecardsPending: cardRows.filter(c => pastInterview.get(c.interview_id)?.interviewer_ids.includes(c.panel_user_id ?? c.panel_profile_id ?? '')).map((c) => {
        const r = pastInterview.get(c.interview_id)!;
        return { id:c.id, canOpen:!!viewer && c.panel_user_id===viewer.userId, interviewId: c.interview_id, candidateName: name(r.candidate_id), panelName: c.panel_user_id?reviewerNames.get(c.panel_user_id)??c.panel_name:c.panel_name, round: r.round, at: r.at };
      }),
      waiting: early.map((m) => ({ candidateName: name(m.candidate_id), positionTitle: titleOf.get(m.position_id) ?? "—", stageName: findStage(stages, m.stage)?.name ?? m.stage, days: days(m.stage_changed_at) })).sort((a, b) => b.days - a.days),
      offersAwaiting: offerRows.map(summarizeOffer),
    },
    roles,
    funnel,
    sources,
  };
  if(viewer){
    const ownPositions=new Set(positions.filter(p=>p.recruiterIds?.includes(viewer.userId)).map(p=>p.id));
    const ownInterviews=new Set(weekRows.filter(r=>r.interviewer_ids.includes(viewer.userId)).map(r=>r.id));
    const hidden = new Set(cardRows.filter(c => c.panel_user_id === viewer.userId && c.dashboard_dismissed_by === viewer.userId).map(c => c.id));
    const pending = dashboard.today.scorecardsPending;
    dashboard.today.scorecardsDismissed = pending.filter(c => c.id && hidden.has(c.id));
    dashboard.today.scorecardsPending = pending.filter(c => !c.id || !hidden.has(c.id));
    const ownOffers=new Set(offerRows.filter(o=>o.status==='released'?!!o.position_id&&ownPositions.has(o.position_id):
      o.created_by!==viewer.userId && o.approval_submitted_by!==viewer.userId && canActAtApprovalLevel(viewer.roles,o.current_level??'') &&
      (o.current_level==='hr_head'?[config.hrHead.userId,config.hrHead.backupUserId]:o.current_level==='director'?[config.director.userId,config.director.backupUserId]:[o.current_approver_id]).includes(viewer.userId)).map(o=>o.id));
    dashboard.myRoleIds=[...ownPositions];
    dashboard.myInterviewWeek=dashboard.interviewWeek.map(day=>({...day,count:weekRows.filter(iv=>ownInterviews.has(iv.id)&&indiaDay(new Date(iv.at))===day.date).length}));
    const ownWaiting=new Set(early.filter(m=>ownPositions.has(m.position_id)).map(m=>m.candidate_id));
    dashboard.myWork={interviews:dashboard.today.interviews.filter(iv=>ownInterviews.has(iv.id)),scorecardsPending:dashboard.today.scorecardsPending.filter(c=>c.canOpen),scorecardsDismissed:dashboard.today.scorecardsDismissed,
      waiting:early.filter(m=>ownWaiting.has(m.candidate_id)&&ownPositions.has(m.position_id)).map(m=>({candidateName:name(m.candidate_id),positionTitle:titleOf.get(m.position_id)??'—',stageName:findStage(stages,m.stage)?.name??m.stage,days:days(m.stage_changed_at)})),
      offersAwaiting:dashboard.today.offersAwaiting.filter(o=>ownOffers.has(o.id))};
  }
  dashboard.today.emails=mail;
  if(dashboard.myWork&&viewer)dashboard.myWork.emails=mail.filter(m=>m.ownerId===viewer.userId);
  return dashboard;
}

/** The longest span the calendar may ask for at once (a month view), in days. */
export const CALENDAR_MAX_DAYS = 42;

/**
 * Owner 2026-11-25 (Hub → Interviews): every interview from `from` up to `to` (ISO instants), across all candidates,
 * with the person's name, the position, and the panel from its scorecards. Cancelled ones are left out. Read-only.
 */
export async function interviewsBetween(client: SupabaseClient, orgId: string, from: Date, to: Date, manager?: { userId: string; all: boolean; mine?:boolean }): Promise<CalendarInterview[]> {
  if (!(to > from) || to.getTime() - from.getTime() > CALENDAR_MAX_DAYS * DAY) throw new CandidateActionError(400, `Ask for up to ${CALENDAR_MAX_DAYS} days at a time.`);
  const { data, error } = await client.from("recruitment_interviews").select("id, candidate_id, application_id, position_id, round, at, mode, venue, status, join_path, interviewer_ids")
    .eq("organization_id", orgId).gte("at", from.toISOString()).lt("at", to.toISOString()).neq("status", "cancelled").order("at").limit(1000);
  if (error) throw error;
  const rows = await liveEntries(client,orgId,(data ?? []) as { id: string; candidate_id: string; application_id: string | null; position_id: string | null; round: string | null; at: string; mode: string | null; venue: string | null; status: InterviewStatus; interviewer_ids:string[]; join_path: string | null }[]).then(items=>manager?.mine?items.filter(iv=>iv.interviewer_ids.includes(manager.userId)):items);
  if (!rows.length) return [];
  const candidateIds = [...new Set(rows.map((r) => r.candidate_id))];
  const positionIds = [...new Set(rows.map((r) => r.position_id).filter((id): id is string => !!id))];
  const names = new Map<string, string>();
  for (let i = 0; i < candidateIds.length; i += 200) {
    const { data: people } = await client.from("candidates").select("id, full_name").in("id", candidateIds.slice(i, i + 200));
    for (const p of (people ?? []) as { id: string; full_name: string }[]) names.set(p.id, p.full_name);
  }
  const [positions, cards, reviewerNames] = await Promise.all([
    positionIds.length ? client.from("candidate_positions").select("id, title, recruiter_ids, recruiter_id, created_by, deleted_at").eq("organization_id", orgId).in("id", positionIds) : Promise.resolve({ data: [], error: null }),
    client.from("recruitment_scorecards").select("interview_id, panel_user_id, panel_profile_id, panel_name").eq("organization_id", orgId).in("interview_id", rows.map((r) => r.id)),
    namesOf(client,[...new Set(rows.flatMap(iv=>iv.interviewer_ids))]),
  ]);
  const byPosition = new Map(((positions.data ?? []) as { id: string; title: string; recruiter_id: string | null; created_by: string | null; deleted_at: string | null }[]).map(p => [p.id, p]));
  const panel = new Map<string, string[]>();
  for (const c of cards.error ? [] : cards.data ?? []) {
    if (c.panel_name && rows.some(iv=>iv.id===c.interview_id&&iv.interviewer_ids.includes(c.panel_user_id ?? c.panel_profile_id))) panel.set(c.interview_id, [...(panel.get(c.interview_id) ?? []), c.panel_name]);
  }
  for(const iv of rows)if(iv.interviewer_ids.every(id=>reviewerNames.has(id)))panel.set(iv.id,iv.interviewer_ids.map(id=>reviewerNames.get(id)??'Interviewer'));
  return rows.map((r) => {
    const position = r.position_id ? byPosition.get(r.position_id) : undefined;
    return {
    id: r.id, candidateId: r.candidate_id, applicationId: r.application_id, joinPath: /^\/(?:meet\/[a-f0-9-]{36}|guest\/[\w-]{32})$/i.test(r.join_path ?? "") ? r.join_path : null, candidateName: names.get(r.candidate_id) ?? "Candidate",
    positionTitle: position?.title ?? null, round: r.round, at: new Date(r.at).toISOString(),
    mode: r.mode, venue: r.venue, status: r.status, panel: panel.get(r.id) ?? [],
    ...(manager ? { canManage: manager.all || !!position && !position.deleted_at && (position.recruiter_id ? assignedRecruiters(position).includes(manager.userId) : position.created_by === manager.userId) } : {}),
    };
  });
}

/**
 * Where these people came from (owner 2026-11-25): the source on each person's newest candidate record, counted once
 * per person. A person can have several records (one per sheet); the newest one speaks for them.
 */
async function pipelineSources(client: SupabaseClient, orgId: string, candidateIds: string[]): Promise<RecruitmentDashboard["sources"]> {
  const newest = new Map<string, { source: string; at: string }>();
  // The batches run together; their rows are read back in batch order, so ties resolve as before.
  const batches = await Promise.all(chunk(candidateIds, 200).map(async batch => {
    const { data, error } = await client.from("candidate_records").select("candidate_id, candidate_source, updated_at")
      .eq("organization_id", orgId).in("candidate_id", batch).is("deleted_at", null);
    if (error) throw error;
    return (data ?? []) as { candidate_id: string; candidate_source: string | null; updated_at: string }[];
  }));
  for (const rows of batches) {
    for (const r of rows) {
      const seen = newest.get(r.candidate_id);
      if (!seen || r.updated_at > seen.at) newest.set(r.candidate_id, { source: r.candidate_source?.trim() || "Not recorded", at: r.updated_at });
    }
  }
  // People with no record left (deleted) still count, as not recorded.
  const counts = new Map<string, number>();
  for (const id of candidateIds) {
    const source = newest.get(id)?.source ?? "Not recorded";
    counts.set(source, (counts.get(source) ?? 0) + 1);
  }
  return [...counts.entries()].map(([source, count]) => ({ source, count })).sort((a, b) => b.count - a.count || a.source.localeCompare(b.source));
}

export async function setScorecardDismissed(client: SupabaseClient, orgId: string, userId: string, id: string, dismissed: boolean) {
  const { data, error } = await client.from('recruitment_scorecards')
    .update({ dashboard_dismissed_by: dismissed ? userId : null })
    .eq('organization_id', orgId).eq('id', id).eq('panel_user_id', userId)
    .is('submitted_at', null).select('id').maybeSingle();
  if (error) throw error;
  if (!data) throw new CandidateActionError(404, 'This pending scorecard is no longer assigned to you.');
}
