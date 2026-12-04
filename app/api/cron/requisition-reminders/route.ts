import { NextRequest, NextResponse } from "next/server";

import { getCandidatesAdmin } from "@/backend/lib/candidates/access";
import { runRequisitionReminders } from "@/backend/lib/candidates/requisition-notify";
import { defaultFlowDeps, organisationsWithFlow, runInterviewJobs, runOfferJobs } from "@/backend/lib/candidates/hiring";
import { organisationsWithWaiting } from "@/backend/lib/candidates/requisitions";
import { organisationsWithScreenings, runScreeningJobs } from "@/backend/lib/candidates/screening";
import { defaultCampaignSenders, organisationsWithOpenCampaigns, processOpenCampaigns } from "@/backend/lib/candidates/outreach-campaigns";

import { runLifecycleReminders } from "@/backend/lib/hr/lifecycleReminders";

export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * GET /api/cron/requisition-reminders — hourly (vercel.json). Stage 2 of the Recruitment Module spec: a hiring
 * request waiting on an approver gets a reminder at 24 h and 48 h and is escalated at 72 h, once each per level, for
 * every organisation with a request waiting. Owner 2026-11-21: also the on-hold chasers (spec A24: day 15 and 20 to the
 * raiser, day 25 to the HR Head) and the HR Head's alert for a role with no recruiter after 48 h (A03).
 * Owner 2026-11-21: also the hiring flow's follow-ups (hiring.ts): interview reminders 24 h and 2 h before, the "mark it"
 * nudge, scorecard chasers, and the offer and joining chasers (A10-A18).
 * Auth: Bearer CRON_SECRET (refused when the secret is not set).
 */
export async function GET(request: NextRequest) {
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret || request.headers.get("authorization") !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const admin = getCandidatesAdmin();
  const started = Date.now();
  let lifecycleNotices = 0;
  try { lifecycleNotices = await runLifecycleReminders(admin, new Date(started), started + 8_000); }
  catch (error) { console.error("[hr/lifecycle] reminder run failed", error); }
  const totals = { organisations: 0, reminders: 0, escalations: 0, holdChasers: 0, unassigned: 0, interviewReminders: 0, interviewNudges: 0, scorecardChasers: 0, offerNotices: 0 };
  for (const orgId of await organisationsWithWaiting(admin)) {
    if (Date.now() - started > 45_000) break;
    try {
      const { reminders, escalations, holdChasers, unassigned } = await runRequisitionReminders(admin, orgId);
      totals.organisations += 1;
      totals.reminders += reminders;
      totals.escalations += escalations;
      totals.holdChasers += holdChasers;
      totals.unassigned += unassigned;
    } catch (error) {
      console.error(`[candidates] requisition reminders failed for ${orgId}`, error);
    }
  }
  for (const orgId of await organisationsWithFlow(admin)) {
    if (Date.now() - started > 50_000) break;
    try {
      const i = await runInterviewJobs(admin, orgId, defaultFlowDeps(orgId));
      totals.interviewReminders += i.reminders;
      totals.interviewNudges += i.nudges;
      totals.scorecardChasers += i.chasers;
      totals.offerNotices += await runOfferJobs(admin, orgId, defaultFlowDeps(orgId));
    } catch (error) {
      console.error(`[candidates] hiring follow-ups failed for ${orgId}`, error);
    }
  }
  let screeningChased = 0;
  let screeningNoResponse = 0;
  for (const orgId of await organisationsWithScreenings(admin)) {
    if (Date.now() - started > 52_000) break;
    try {
      const s = await runScreeningJobs(admin, orgId);
      screeningChased += s.chased;
      screeningNoResponse += s.noResponse;
    } catch (error) {
      console.error(`[candidates] screening follow-ups failed for ${orgId}`, error);
    }
  }
  // Owner 2026-11-24: bulk and automatic outreach still queued get their next batches (automatic ones in working hours).
  let outreachSent = 0;
  for (const orgId of await organisationsWithOpenCampaigns(admin)) {
    if (Date.now() - started > 55_000) break;
    try {
      outreachSent += await processOpenCampaigns(admin, orgId, defaultCampaignSenders(admin, orgId), started + 55_000);
    } catch (error) {
      console.error(`[candidates] outreach batches failed for ${orgId}`, error);
    }
  }
  return NextResponse.json({ ok: true, ...totals, lifecycleNotices, screeningChased, screeningNoResponse, outreachSent, ms: Date.now() - started });
}
