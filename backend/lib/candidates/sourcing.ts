import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import type { Actor } from "./actions";
import { openLink } from "./applications";
import { filterRecords, parseFilters } from "./filter-search";
import { allRows } from "./paged-rows";
import { getPosition } from "./positions";
import { CandidateActionError } from "./records";
import { loadRecruitmentConfig } from "./requisitions";
import { type JobPosting, type PositionSourcing } from "./sourcing-types";
import { addWorkingDays, DAY, indiaDayStart, isWorkingDay } from "./workdays";

const POSTINGS = "recruitment_job_postings";
const channel = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/);
const details = { channel, channelDetail: z.string().trim().max(150).optional().default("") };
const action = z.discriminatedUnion("action", [
  z.object({ action: z.literal("search") }),
  z.object({ action: z.literal("complete") }),
  z.object({ action: z.literal("draft"), ...details }),
  z.object({
    action: z.literal("record"), ...details, postedAt: z.iso.datetime({ offset: true }),
    postUrl: z.string().trim().max(2000).refine(value => value === "" || /^https?:\/\//i.test(value) && URL.canParse(value)).optional(),
    postText: z.string().trim().min(1).max(20_000),
  }),
]);

function postingDeadline(approvedAt: string, days: number, holidays: readonly string[] = []) {
  let approval = new Date(approvedAt);
  while (!isWorkingDay(approval, holidays)) approval = new Date(indiaDayStart(approval) + DAY);
  return addWorkingDays(approval, days, holidays);
}

export function postingDeadlineReached(approvedAt: string, at: Date, days: number, holidays: readonly string[] = []) {
  return at >= postingDeadline(approvedAt, days, holidays);
}

export async function hasJobPosting(client: SupabaseClient, orgId: string, positionId: string, approvedAt: string) {
  const query = await client.from(POSTINGS).select("id").eq("organization_id", orgId).eq("position_id", positionId)
    .gte("posted_at", approvedAt).limit(1).maybeSingle();
  if (query.error?.code === "PGRST205" || query.error?.code === "42P01") return null;
  if (query.error) throw query.error;
  return !!query.data;
}

type PostingRow = { channel_label: string | null; id: string; channel: JobPosting["channel"]; channel_detail: string | null; posted_at: string; post_url: string | null; post_text: string; jd_version: number | null };

export async function positionSourcing(client: SupabaseClient, orgId: string, positionId: string, now = new Date()): Promise<PositionSourcing> {
  const [pos, posts, req, config] = await Promise.all([
    client.from("candidate_positions").select("database_searched_at, database_match_count, sourcing_completed_at")
      .eq("organization_id", orgId).eq("id", positionId).is("deleted_at", null).maybeSingle(),
    allRows<PostingRow>((from, to) => client.from(POSTINGS).select("id, channel, channel_label, channel_detail, posted_at, post_url, post_text, jd_version")
      .eq("organization_id", orgId).eq("position_id", positionId).order("posted_at", { ascending: false }).order("id").range(from, to)),
    client.from("recruitment_requisitions").select("decided_at").eq("organization_id", orgId).eq("position_id", positionId)
      .eq("status", "approved").is("deleted_at", null).order("decided_at", { ascending: false }).limit(1).maybeSingle(),
    loadRecruitmentConfig(client, orgId),
  ]);
  if (pos.error) throw pos.error;
  if (req.error) throw req.error;
  if (!pos.data) throw new CandidateActionError(404, "That position no longer exists.");
  const approvedAt = req.data?.decided_at;
  const postingDays = config.outreach.deadlines.jdPosting;
  const due = approvedAt ? postingDeadline(approvedAt, postingDays, config.outreach.holidays) : null;
  const first = approvedAt && posts.filter(post => Date.parse(post.posted_at) >= Date.parse(approvedAt))
    .sort((a, b) => Date.parse(a.posted_at) - Date.parse(b.posted_at))[0];
  const postingStatus = !due ? "no_approval" : first
    ? new Date(first.posted_at) > due ? "posted_late" : "on_time"
    : now >= due ? "overdue" : "due";
  return {
    channels: config.outreach.postingChannels,
    searchedAt: pos.data.database_searched_at, matchCount: pos.data.database_match_count, completedAt: pos.data.sourcing_completed_at,
    postings: posts.map(p => ({ id: p.id, channel: p.channel, channelLabel: p.channel_label, channelDetail: p.channel_detail, postedAt: p.posted_at, postUrl: p.post_url, postText: p.post_text, jdVersion: p.jd_version })),
    postingDays, postingDueAt: due?.toISOString() ?? null, postingStatus,
  };
}

export async function updatePositionSourcing(client: SupabaseClient, orgId: string, by: Actor, positionId: string, body: unknown, now = new Date()) {
  const input = action.safeParse(body);
  if (!input.success) throw new CandidateActionError(400, "Check the posting channel, date, URL and text.");
  const fields = input.data;
  const position = await getPosition(client, orgId, positionId);
  if (position.status !== "open") throw new CandidateActionError(409, "Reopen the position before changing sourcing.");
  if (fields.action !== "search" && !(await positionSourcing(client, orgId, positionId, now)).searchedAt) {
    throw new CandidateActionError(409, "Search the candidate database for this position first.");
  }
  if (fields.action === "complete") {
    const { error } = await client.from("candidate_positions").update({ sourcing_completed_at: now.toISOString(), sourcing_completed_by: by.id })
      .eq("organization_id", orgId).eq("id", positionId).eq("status", "open").is("deleted_at", null)
      .not("database_searched_at", "is", null).is("sourcing_completed_at", null);
    if (error) throw error;
    const sourcing = await positionSourcing(client, orgId, positionId, now);
    if (!sourcing.searchedAt) throw new CandidateActionError(409, "Search the candidate database for this position first.");
    if (!sourcing.completedAt) throw new CandidateActionError(409, "The position changed. Refresh and try again.");
    return { sourcing };
  }
  if (fields.action === "search") {
    const saved = parseFilters(position.filters);
    const filters = parseFilters({
      ...saved, showBlacklisted: false,
      keywords: saved.keywords.length ? saved.keywords : [{ text: (position.designation || position.title).slice(0, 60), required: true }],
      locations: saved.locations.length ? saved.locations : position.location ? [position.location.slice(0, 60)] : [],
    });
    const matches = await filterRecords(client, orgId, filters, 1, 20,undefined,true);
    const { error } = await client.from("candidate_positions").update({
      database_searched_at: now.toISOString(), database_searched_by: by.id, database_match_count: matches.total,
    }).eq("organization_id", orgId).eq("id", positionId).eq("status", "open").is("deleted_at", null).is("sourcing_completed_at", null);
    if (error) throw error;
    return { sourcing: await positionSourcing(client, orgId, positionId, now), matches };
  }
  const settings = (await loadRecruitmentConfig(client, orgId)).outreach;
  if (!Object.hasOwn(settings.postingChannels, fields.channel)) throw new CandidateActionError(400, "Choose a configured posting channel.");
  if (fields.action === "draft") {
    const source = [settings.postingChannels[fields.channel], fields.channelDetail].filter(Boolean).join(" · ");
    const req = await client.from("recruitment_requisitions").select("required_skills, min_experience_years")
      .eq("organization_id", orgId).eq("position_id", positionId).eq("status", "approved").is("deleted_at", null)
      .order("decided_at", { ascending: false }).limit(1).maybeSingle();
    if (req.error) throw req.error;
    const link = await openLink(client, orgId, positionId, by.id, source);
    const experience = Number(req.data?.min_experience_years ?? 0);
    const facts = [position.department, position.location, position.employmentType?.replace(/_/g, " "),
      `${position.openings} ${position.openings === 1 ? "opening" : "openings"}`, position.education,
      experience > 0 ? `${experience}+ years of experience` : null].filter(Boolean).join(" · ");
    const skills = Array.isArray(req.data?.required_skills) && req.data.required_skills.length ? `Required skills\n${req.data.required_skills.join(", ")}` : "";
    const jd = (position.jdText || position.summary || "").trim().slice(0, 18_000);
    const apply = `\n\nApply here\n${link.url}`;
    const postText = [position.title, facts, skills, jd].filter(Boolean).join("\n\n").slice(0, 20_000 - apply.length);
    return { postText: postText + apply, applicationUrl: link.url };
  }
  const posted = new Date(fields.postedAt);
  if (!Number.isFinite(+posted) || posted > now) throw new CandidateActionError(400, "Enter the actual posting date and time, up to now.");
  const { error } = await client.from(POSTINGS).insert({
    organization_id: orgId, position_id: positionId, channel: fields.channel, channel_label: settings.postingChannels[fields.channel], channel_detail: fields.channelDetail || null,
    posted_at: posted.toISOString(), post_url: fields.postUrl || null, post_text: fields.postText,
    jd_id: position.jd?.id ?? null, jd_version: position.jd?.version ?? null, recorded_by: by.id,
  });
  if (error && error.code !== "23505") throw error;
  return { sourcing: await positionSourcing(client, orgId, positionId, now) };
}
