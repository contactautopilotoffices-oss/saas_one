import { assignedRecruiters } from "./assigned-recruiters";
import type { SupabaseClient } from "@supabase/supabase-js";
import { loadRecruitmentConfig } from "./requisitions";
import { allRows } from "./paged-rows";
import { boardColumns, CANDIDATE_APPROVAL_STAGES, findStage, firstStage } from "./stage-list";
import { loadStages } from "./stages";
import type { OfferStatus, RecruitmentReport } from "./types";
import { DAY, workingDaysBetween } from "./workdays";

const HOUR = DAY / 24;
const MISSING_VIEW = ["42P01", "PGRST205"];
const NOT_RECORDED = "Not recorded";
const UNASSIGNED = "No recruiter yet";
const avg = (numbers: number[]) => numbers.length ? Math.round(numbers.reduce((sum, n) => sum + n, 0) / numbers.length * 10) / 10 : null;
const percent = (n: number, total: number) => total ? Math.round(n * 100 / total) : null;
const pair = (position: string | null, candidate: string) => `${position}/${candidate}`;

type Position = { id: string; title: string; department: string | null; location: string | null; recruiter_id: string | null; created_at: string; closed_at: string | null; target_days: number };
type Entry = { id: string; position_id: string; candidate_id: string; added_at: string; deleted_at: string | null; stage: string; stage_changed_at: string; remark: string | null; source: string; reused: boolean };
type Offer = { id: string; position_id: string | null; requisition_id: string | null; candidate_id: string; status: OfferStatus; released_at: string | null; response_at: string | null; joined_at: string | null; updated_at: string; dropped_reason: string | null };
type Request = { id: string; position_id: string | null; submitted_at: string | null; decided_at: string; status: string };
type Interview = { id: string; position_id: string | null; candidate_id: string; at: string };
type Card = { interview_id: string; panel_name: string | null; submitted_at: string };
type History = { position_id: string; candidate_id: string; to_value: string; remark: string | null; meta: { stage?: string; stageKind?: string; column?: string }; created_at: string };
type Event = { created_at: string; by_name: string | null };
type OfferEvent = Event & { offer_id: string; action: string };

async function entriesFor(client: SupabaseClient, orgId: string, until: string, positionId?: string) {
  const columns = "id, position_id, candidate_id, added_at, deleted_at, stage, stage_changed_at, remark";
  const read = (table: string, select: string) => allRows<Entry>((from, to) => {
    let q = client.from(table).select(select).eq("organization_id", orgId).lt("added_at", until);
    if (positionId) q = q.eq("position_id", positionId);
    return q.order("id").range(from, to);
  });
  try {
    return await read("recruitment_report_entries", `${columns}, source, reused`);
  } catch (error) {
    if (!MISSING_VIEW.includes((error as { code?: string }).code ?? "")) throw error;
    const rows = await read("candidate_position_members", columns);
    return rows.map(row => ({ ...row, source: NOT_RECORDED, reused: false }));
  }
}

export async function recruitmentReport(client: SupabaseClient, orgId: string, from: Date, to: Date, positionId?: string): Promise<RecruitmentReport> {
  const { outreach } = await loadRecruitmentConfig(client, orgId);
  const start = from.toISOString();
  const end = to.toISOString();
  const within = (value: string | null) => !!value && Date.parse(value) >= +from && Date.parse(value) < +to;
  const wasBeforeEnd = (value: string | null) => !!value && Date.parse(value) < +to;
  const elapsed = (a: string | null, b: string | null, unit: number) => {
    if (!a || !b) return null;
    const value = (Date.parse(b) - Date.parse(a)) / unit;
    return value >= 0 ? value : null;
  };
  const select = (table: string, columns: string) => client.from(table).select(columns).eq("organization_id", orgId);
  const byPosition = <T extends { eq(column: string, value: string): T }>(query: T) => positionId ? query.eq("position_id", positionId) : query;
  const [positions, entries, offers, requests, interviews, cards, moves, requestEvents, offerEvents, { stages }] = await Promise.all([
    allRows<Position>((a, b) => {
      let q = select("candidate_positions", "id, title, department, location, recruiter_ids, recruiter_id, created_at, closed_at, target_days").is("deleted_at", null).lt("created_at", end);
      if (positionId) q = q.eq("id", positionId);
      return q.order("id").range(a, b);
    }),
    entriesFor(client, orgId, end, positionId),
    allRows<Offer>((a, b) => byPosition(select("recruitment_offers", "id, position_id, requisition_id, candidate_id, status, released_at, response_at, joined_at, updated_at, dropped_reason"))
      .lt("created_at", end).order("id").range(a, b)),
    allRows<Request>((a, b) => byPosition(select("recruitment_requisitions", "id, position_id, submitted_at, decided_at, status"))
      .eq("status", "approved").is("deleted_at", null).lt("decided_at", end).order("id").range(a, b)),
    allRows<Interview>((a, b) => byPosition(select("recruitment_interviews", "id, position_id, candidate_id, at")).eq("status", "done").lt("at", end).order("id").range(a, b)),
    allRows<Card>((a, b) => select("recruitment_scorecards", "interview_id, panel_name, submitted_at").gte("submitted_at", start).lt("submitted_at", end).order("id").range(a, b)),
    allRows<History>((a, b) => byPosition(select("candidate_actions", "position_id, candidate_id, to_value, remark, meta, created_at")).eq("action", "stage_change")
      .lt("created_at", end).order("id").range(a, b)),
    allRows<Event & { requisition_id: string }>((a, b) => select("recruitment_requisition_approvals", "requisition_id, created_at, by_name").eq("action", "approved").lt("created_at", end).order("id").range(a, b)),
    allRows<OfferEvent>((a, b) => select("recruitment_offer_events", "offer_id, created_at, by_name, action")
      .in("action", ["proposed", "resubmitted", "breakup_edited", "approved", "dropped"]).lt("created_at", end).order("id").range(a, b)),
    loadStages(client, orgId),
  ]);
  const userIds = [...new Set(positions.flatMap(assignedRecruiters))];
  const names = new Map<string, string>();
  for (let i = 0; i < userIds.length; i += 100) {
    const { data, error } = await client.from("users").select("id, full_name").in("id", userIds.slice(i, i + 100));
    if (error) throw error;
    for (const user of data ?? []) if (user.full_name) names.set(user.id, user.full_name);
  }
  const positionOf = new Map(positions.map(p => [p.id, p]));
  const recruiterOf = (p: Position | undefined) => p?.recruiter_id ? assignedRecruiters(p).map(id => names.get(id) ?? NOT_RECORDED).join(", ") : UNASSIGNED;
  const approved = new Map(requests.map(r => [r.id, r]));
  const approvedPosition = new Map(requests.filter(r => r.position_id).sort((a, b) => Date.parse(a.decided_at) - Date.parse(b.decided_at)).map(r => [r.position_id, r]));
  const orderedEntries = new Map<string, Entry[]>();
  for (const entry of entries.sort((a, b) => Date.parse(b.added_at) - Date.parse(a.added_at))) {
    const key = pair(entry.position_id, entry.candidate_id);
    const list = orderedEntries.get(key) ?? [];
    list.push(entry);
    orderedEntries.set(key, list);
  }
  const entryAt = (position: string | null, candidate: string, time: string | null) => time
    ? orderedEntries.get(pair(position, candidate))?.find(e => Date.parse(e.added_at) <= Date.parse(time))
    : undefined;
  const byPair = <T extends { position_id: string | null; candidate_id: string }>(items: T[]) => {
    const grouped = new Map<string, T[]>();
    for (const item of items) {
      const key = pair(item.position_id, item.candidate_id);
      const list = grouped.get(key) ?? [];
      list.push(item);
      grouped.set(key, list);
    }
    return grouped;
  };
  const movesByPair = byPair(moves);
  const interviewsByPair = byPair(interviews);
  const stageNamed = new Map(stages.map(s => [s.name.toLowerCase(), s]));
  const stageOf = (event: History) => findStage(stages, event.meta?.stage ?? "") ?? stageNamed.get(event.to_value?.toLowerCase());
  const columns = boardColumns(stages, () => true);
  const columnOf = new Map(columns.flatMap((col, i) => col.stages.map(s => [s.key, i] as const)));
  const funnel = columns.map((c, i) => ({ column: c.name, reached: 0, rejected: 0, advanced: i < columns.length - 1 ? 0 as number | null : null }));
  const shortlisted = (stage: string) => ["shortlisted", "interview", "offer", "joined", "final_select", "director_pending", ...CANDIDATE_APPROVAL_STAGES].includes(stage) || /^l[1-3]_(?:pending|select)$/.test(stage);
  const sourceCounts = new Map<string, RecruitmentReport["metrics"]["sourceEffectiveness"][number]>();
  const countSource = (source: string, measure: "sourced" | "shortlisted" | "interviewed" | "joined") => {
    const totals = sourceCounts.get(source) ?? { source, sourced: 0, shortlisted: 0, interviewed: 0, joined: 0 };
    totals[measure] += 1;
    sourceCounts.set(source, totals);
  };
  const cohort = new Map(entries.filter(e => within(e.added_at)).reverse().map(e => [pair(e.position_id, e.candidate_id), e]));
  const pipelines = new Set<string>();
  const reused = new Set<string>();
  for (const [key, e] of cohort) {
    pipelines.add(e.position_id);
    if (e.reused) reused.add(e.position_id);
    countSource(e.source, "sourced");
    const went = (movesByPair.get(key) ?? []).filter(move => Date.parse(move.created_at) >= Date.parse(e.added_at)).map(stageOf).filter(s => s !== undefined);
    if (wasBeforeEnd(e.stage_changed_at)) {
      const current = findStage(stages, e.stage);
      if (current) went.push(current);
    }
    const reached = new Set<number>([columnOf.get(firstStage(stages).key) ?? 0]);
    const rejected = new Set<number>();
    for (const stage of went) {
      const column = columnOf.get(stage.key);
      if (column === undefined) continue;
      reached.add(column);
      if (stage.kind === "rejected") rejected.add(column);
    }
    const furthest = Math.max(...reached);
    for (const column of reached) {
      if (!funnel[column]) continue;
      funnel[column].reached += 1;
      if (funnel[column].advanced !== null && furthest > column) funnel[column].advanced! += 1;
      if (rejected.has(column)) funnel[column].rejected += 1;
    }
  }
  for (const [key, list] of orderedEntries) {
    const firstEntry = list[list.length - 1];
    const firstAt = Date.parse(firstEntry.added_at);
    const shortlistDates = (movesByPair.get(key) ?? []).filter(move => {
      const stage = stageOf(move);
      return stage?.kind === "progress" && shortlisted(stage.key);
    }).map(move => move.created_at);
    shortlistDates.push(...list.filter(e => shortlisted(e.stage) && wasBeforeEnd(e.stage_changed_at)).map(e => e.stage_changed_at));
    const held = (interviewsByPair.get(key) ?? []).filter(i => Date.parse(i.at) >= firstAt);
    const shortlistAt = [...shortlistDates, ...held.map(i => i.at)].filter(at => Date.parse(at) >= firstAt)
      .sort((a, b) => Date.parse(a) - Date.parse(b))[0] ?? null;
    if (within(shortlistAt)) countSource(entryAt(firstEntry.position_id, firstEntry.candidate_id, shortlistAt)?.source ?? firstEntry.source, "shortlisted");
    const interview = held.filter(i => within(i.at)).sort((a, b) => Date.parse(a.at) - Date.parse(b.at))[0];
    if (interview) countSource(entryAt(interview.position_id, interview.candidate_id, interview.at)?.source ?? firstEntry.source, "interviewed");
  }
  const grouped = <T extends object, L extends object>(rows: T[], label: (row: T) => L, value: (row: T) => number) => {
    const groups = new Map<string, { label: L; values: number[] }>();
    for (const row of rows) {
      const group = label(row);
      const id = JSON.stringify(group);
      const prior = groups.get(id) ?? { label: group, values: [] };
      prior.values.push(value(row));
      groups.set(id, prior);
    }
    return [...groups.values()];
  };
  const acceptedStatus = (o: Offer) => ["accepted", "joined", "dropped"].includes(o.status);
  const cohortAccepted = offers.filter(o => acceptedStatus(o) && within(o.response_at));
  const acceptedTimes = cohortAccepted.map(o => {
    const p = o.position_id ? positionOf.get(o.position_id) : undefined;
    const req = (o.requisition_id && approved.get(o.requisition_id)) || approvedPosition.get(o.position_id);
    const e = entryAt(o.position_id, o.candidate_id, o.response_at);
    return { role: p?.title ?? NOT_RECORDED, department: p?.department ?? null, recruiter: recruiterOf(p), source: e?.source ?? NOT_RECORDED,
      fill: elapsed(req?.decided_at ?? null, o.response_at, DAY), hire: elapsed(e?.added_at ?? null, o.response_at, DAY) };
  });
  const timeToFill = acceptedTimes.flatMap(r => r.fill === null ? [] : [{ ...r, days: r.fill }]);
  const timeToHire = acceptedTimes.flatMap(r => r.hire === null ? [] : [{ ...r, days: r.hire }]);
  const released = offers.filter(o => within(o.released_at));
  const accepted = released.filter(o => acceptedStatus(o) && wasBeforeEnd(o.response_at)).length;
  const declined = released.filter(o => o.status === "declined" && wasBeforeEnd(o.response_at)).length;
  const waiting = released.filter(o => !wasBeforeEnd(o.response_at) && (o.status !== "withdrawn" || !wasBeforeEnd(o.updated_at))).length;
  const drops = new Map(offerEvents.filter(e => e.action === "dropped").sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at)).map(e => [e.offer_id, e.created_at]));
  const droppedAt = (o: Offer) => o.status === "dropped" ? drops.get(o.id) ?? o.updated_at : null;
  // Include accepted offers carried into this period and stop counting them after joining or dropping.
  const activeAcceptances = offers.filter(o => {
    const exit = o.joined_at ?? droppedAt(o);
    return acceptedStatus(o) && wasBeforeEnd(o.response_at) && (!exit || Date.parse(exit) >= +from);
  });
  const dropped = activeAcceptances.filter(o => within(droppedAt(o)));
  const reasons = new Map<string, number>();
  for (const o of dropped) {
    const reason = o.dropped_reason?.trim() || NOT_RECORDED;
    reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
  }
  const joined = offers.filter(o => within(o.joined_at)).map(o => {
    const p = o.position_id ? positionOf.get(o.position_id) : undefined;
    const e = entryAt(o.position_id, o.candidate_id, o.response_at ?? o.joined_at);
    const source = e?.source ?? NOT_RECORDED;
    countSource(source, "joined");
    return { role: p?.title ?? NOT_RECORDED, department: p?.department ?? null, source };
  });
  const interviewAt = new Map(interviews.map(i => [i.id, i.at]));
  const feedback = cards.flatMap(card => {
    const days = elapsed(interviewAt.get(card.interview_id) ?? null, card.submitted_at, DAY);
    return days === null ? [] : [{ panel: card.panel_name ?? NOT_RECORDED, days }];
  });
  const reqBy = new Map(requestEvents.sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at)).map(e => [e.requisition_id, e.by_name]));
  const reqApprovals = requests.filter(r => within(r.decided_at)).flatMap(r => {
    const hours = elapsed(r.submitted_at, r.decided_at, HOUR);
    return hours === null ? [] : [{ kind: "Hiring request" as const, approver: reqBy.get(r.id) ?? NOT_RECORDED, hours }];
  });
  const approvedOffers = new Set(offers.filter(o => !["pending", "rejected", "withdrawn"].includes(o.status)).map(o => o.id));
  const proposals = new Map<string, string>(), decisions = new Map<string, OfferEvent>();
  for (const event of offerEvents.sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))) {
    if (event.action === "approved") decisions.set(event.offer_id, event);
    else if (event.action !== "dropped") { proposals.set(event.offer_id, event.created_at); decisions.delete(event.offer_id); }
  }
  const offerApprovals = [...decisions.values()].filter(e => approvedOffers.has(e.offer_id) && within(e.created_at)).flatMap(e => {
    const hours = elapsed(proposals.get(e.offer_id) ?? null, e.created_at, HOUR);
    return hours === null ? [] : [{ kind: "Offer" as const, approver: e.by_name ?? NOT_RECORDED, hours }];
  });
  const rejected = moves.flatMap(event => {
    const stage = stageOf(event);
    if (!within(event.created_at) || (event.meta?.stageKind !== "rejected" && stage?.kind !== "rejected")) return [];
    return [{ stage: event.meta?.column ?? stage?.column ?? event.to_value, reason: event.remark?.trim() || "No reason given" }];
  });
  const openRoles = positions.filter(p => approvedPosition.has(p.id) && !wasBeforeEnd(p.closed_at)).map(p => ({
    id: p.id, role: p.title, department: p.department, location: p.location, recruiter: recruiterOf(p),
    workingDaysOpen: workingDaysBetween(new Date(approvedPosition.get(p.id)!.decided_at!), new Date(+to - 1), outreach.holidays), targetDays: p.target_days,
    candidates: entries.filter(e => {
      if (e.position_id !== p.id || wasBeforeEnd(e.deleted_at)) return false;
      if (wasBeforeEnd(e.stage_changed_at)) return findStage(stages, e.stage)?.kind === "progress";
      const last = (movesByPair.get(pair(p.id, e.candidate_id)) ?? []).filter(m => Date.parse(m.created_at) >= Date.parse(e.added_at))
        .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))[0];
      return (last ? stageOf(last) : firstStage(stages))?.kind === "progress";
    }).length,
  })).sort((a, b) => b.workingDaysOpen - a.workingDaysOpen);
  const workloads = openRoles.flatMap(role => {
    const recruiters = assignedRecruiters(positionOf.get(role.id) ?? null);
    return (recruiters.length ? recruiters.map(id=>names.get(id) ?? NOT_RECORDED) : [UNASSIGNED]).map(recruiter => ({role,recruiter}));
  });
  return {
    from: start, to: end, openRoles, funnel,
    positions: positions.filter(p => !wasBeforeEnd(p.closed_at) || pipelines.has(p.id))
      .map(p => ({ id: p.id, role: p.title, location: p.location })).sort((a, b) => a.role.localeCompare(b.role)),
    hires: grouped(joined, r => r, () => 1).map(g => ({ ...g.label, joined: g.values.length })),
    metrics: {
      periodDays: Math.round((+to - +from) / DAY),
      timeToFill: { days: avg(timeToFill.map(r => r.days)), offers: timeToFill.length },
      timeToFillBreakdown: grouped(timeToFill, ({ role, department, recruiter }) => ({ role, department, recruiter }), r => r.days)
        .map(g => ({ ...g.label, days: avg(g.values), offers: g.values.length })),
      timeToHire: { days: avg(timeToHire.map(r => r.days)), offers: timeToHire.length },
      timeToHireBreakdown: grouped(timeToHire, ({ role, source }) => ({ role, source }), r => r.days)
        .map(g => ({ ...g.label, days: avg(g.values), offers: g.values.length })),
      offerAcceptance: { released: released.length, accepted, declined, waiting, ratePct: percent(accepted, released.length) },
      offerDrop: { accepted: activeAcceptances.length, dropped: dropped.length, ratePct: percent(dropped.length, activeAcceptances.length), reasons: [...reasons].map(([reason, count]) => ({ reason, count })) },
      databaseReuse: { pipelines: pipelines.size, reused: reused.size, ratePct: percent(reused.size, pipelines.size) },
      feedbackTurnaround: { days: avg(feedback.map(r => r.days)), scorecards: feedback.length,
        byPanel: [...new Set(feedback.map(r => r.panel))].map(panel => { const rows = feedback.filter(r => r.panel === panel); return { panel, days: avg(rows.map(r => r.days)), scorecards: rows.length }; }) },
      sourceEffectiveness: [...sourceCounts.values()].sort((a, b) => b.sourced - a.sourced),
      rejectionReasons: grouped(rejected, r => r, () => 1).map(g => ({ ...g.label, count: g.values.length })).sort((a, b) => b.count - a.count),
      approvalTurnaround: { requisitionHours: avg(reqApprovals.map(r => r.hours)), requisitions: reqApprovals.length, offerHours: avg(offerApprovals.map(r => r.hours)), offers: offerApprovals.length },
      approvalByApprover: grouped([...reqApprovals, ...offerApprovals], ({ kind, approver }) => ({ kind, approver }), r => r.hours)
        .map(g => ({ ...g.label, hours: avg(g.values), count: g.values.length })),
      recruiterLoad: [...new Set(workloads.map(r => r.recruiter))].map(recruiter => { const rows = workloads.filter(r => r.recruiter === recruiter).map(r=>r.role); return {
        recruiter, openRoles: rows.length, inPipeline: rows.reduce((n, r) => n + r.candidates, 0), ageing: rows.filter(r => r.workingDaysOpen > r.targetDays).length,
      }; }).sort((a, b) => b.inPipeline - a.inPipeline),
    },
  };
}
