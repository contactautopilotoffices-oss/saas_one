/**
 * In-memory Postgres for the Candidate Search tests. pgvector is not installed for PGlite here, so
 * `extensions.vector` is stubbed as a text domain holding "[x,y,...]" (the format the app sends) with a cosine
 * `<=>` operator. Everything else is the migration's own SQL.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

import { PGlite } from "@electric-sql/pglite";

export const MIGRATION = readFileSync(path.join("supabase", "migrations", "20261102000003_candidate_search.sql"), "utf8")
  .replace(/create extension if not exists vector with schema extensions;/i, "")
  .replace(/extensions\.vector\(768\)/g, "extensions.vector");

const STUBS = `
  create schema if not exists storage;
  create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);

  create schema if not exists extensions;
  create schema if not exists auth;
  create table if not exists auth.users (id uuid primary key);
  create table if not exists public.organizations (id uuid primary key);
  do $$ begin create role authenticated; exception when duplicate_object then null; end $$;
  do $$ begin create role anon; exception when duplicate_object then null; end $$;
  create domain extensions.vector as text;
  create function extensions.cosine_distance(a text, b text) returns float8 language sql immutable as $$
    with v as (select translate(a, '[]', '{}')::float8[] as x, translate(b, '[]', '{}')::float8[] as y)
    select 1 - (select sum(p * q) from v, unnest(v.x, v.y) as t(p, q))
             / nullif(sqrt((select sum(p * p) from v, unnest(v.x) p)) * sqrt((select sum(q * q) from v, unnest(v.y) q)), 0)
    from v
  $$;
  create operator extensions.<=> (leftarg = text, rightarg = text, function = extensions.cosine_distance);
`;

/** The Task Manager's model-settings table (20261028140001) and the follow-up that adds the Candidate Search jobs. */
export const TASK_AI_MODELS_MIGRATION = readFileSync(path.join("supabase", "migrations", "20261028140001_task_manager_ai_models.sql"), "utf8");
export const AI_MODELS_MIGRATION = readFileSync(path.join("supabase", "migrations", "20261102000004_candidate_search_ai_models.sql"), "utf8");
/** Permanent delete, clear all, the AI fix log and the 'candidate_fix' job (owner 2026-11-03). */
export const PURGE_AI_FIX_MIGRATION = readFileSync(path.join("supabase", "migrations", "20261103000001_candidate_search_purge_and_ai_fix.sql"), "utf8");
/** Automatic background indexing with Jina (owner 2026-11-03); same vector stub as MIGRATION. */
export const AUTO_INDEXING_MIGRATION = readFileSync(path.join("supabase", "migrations", "20261103000002_candidate_search_auto_indexing.sql"), "utf8")
  .replace(/extensions\.vector\(768\)/g, "extensions.vector");

/** The fields resumes will fill (owner 2026-11-07); the filter panel must also work before it is applied. */
export const RESUME_FIELDS_MIGRATION = readFileSync(path.join("supabase", "migrations", "20261107000001_candidate_search_resume_fields.sql"), "utf8");

/** Resume files and the private bucket's file-type rules. */
export const RESUME_FILES_MIGRATION = readFileSync(path.join("supabase", "migrations", "20261107000002_candidate_resume_files.sql"), "utf8");
/** Resume text, contacts and the link to a candidate (owner 2026-11-10, phase 2); recreates the filter view with has_resume. */
export const RESUME_LINKS_MIGRATION = readFileSync(path.join("supabase", "migrations", "20261110000001_candidate_resume_links.sql"), "utf8");
/** Files removed as not resumes keep a row with status 'rejected' (owner 2026-11-10). */
export const RESUME_REJECTS_MIGRATION = readFileSync(path.join("supabase", "migrations", "20261110000002_candidate_resume_rejects.sql"), "utf8");
/** Details read from resumes by a model (owner 2026-11-11, phase 4): candidate columns, file columns, the view again. */
export const RESUME_EXTRACTION_MIGRATION = readFileSync(path.join("supabase", "migrations", "20261111000002_candidate_resume_extraction.sql"), "utf8");
/** Scanned resumes typed out by a model (owner 2026-11-11): two more text statuses and the scan's cost columns. */
export const RESUME_SCANS_MIGRATION = readFileSync(path.join("supabase", "migrations", "20261111000003_candidate_resume_scans.sql"), "utf8");
/** Which of a person's fields were worked out from the resume's employers (owner 2026-11-11). */
export const INFERRED_FIELDS_MIGRATION = readFileSync(path.join("supabase", "migrations", "20261111000004_candidate_inferred_fields.sql"), "utf8");
/** Recruitment step 4 (owner 2026-11-15): positions, insert-only history, blacklist, the "Others" status, the view again. */
export const RECRUITMENT_MIGRATION = readFileSync(path.join("supabase", "migrations", "20261115000002_recruitment_positions_actions_blacklist.sql"), "utf8")
  .replace(/extensions\.vector\(768\)/g, "extensions.vector");
/** Calls (owner 2026-11-16, plan P3 + P7): call_analyses. PGlite has no storage schema, so the bucket row is left out. */
export const CALLS_MIGRATION = readFileSync(path.join("supabase", "migrations", "20261116000001_call_analyses.sql"), "utf8")
  .replace(/insert into storage\.buckets[\s\S]*?on conflict \(id\) do nothing;/i, "");
/** Outreach on WhatsApp (owner 2026-11-16): candidate_outreach and the 'outreach_sent' history action. */
export const OUTREACH_MIGRATION = readFileSync(path.join("supabase", "migrations", "20261116000003_candidate_outreach.sql"), "utf8");
/** "Already in the database" (owner 2026-11-16): where an upload came from, and the 'duplicate_flagged' history action. */
export const SOURCING_MIGRATION = readFileSync(path.join("supabase", "migrations", "20261116000004_sourcing_duplicates.sql"), "utf8");
/** A position as a job record (owner 2026-11-16): designation, employment type, openings, hiring manager, priority, education, budget, summary. */
export const POSITION_DETAILS_MIGRATION = readFileSync(path.join("supabase", "migrations", "20261116000005_position_details.sql"), "utf8");
/** Which round a call was for (owner 2026-11-17): call_analyses.call_round. */
export const CALL_ROUNDS_MIGRATION = readFileSync(path.join("supabase", "migrations", "20261117000001_call_rounds.sql"), "utf8");
/** Links automatic interview analyses back to their meeting_notes row. */
export const CALL_MEETING_MIGRATION = readFileSync(path.join("supabase", "migrations", "20261126000002_call_analysis_meeting_link.sql"), "utf8");
/** The JD library (owner 2026-11-17): JDs, their versions, and the version each position was opened from. */
export const JD_LIBRARY_MIGRATION = readFileSync(path.join("supabase", "migrations", "20261117000002_jd_library.sql"), "utf8");
/**
 * Manpower requisitions (owner 2026-11-17). The tables it needs that no candidate migration creates (the app has them
 * from older migrations): users, organization_memberships, organization_settings, email_action_tokens.
 */
export const REQUISITIONS_STUBS = `
  create table if not exists public.users (id uuid primary key references auth.users (id), full_name text, email text, phone text, is_master_admin boolean default false);
  create table if not exists public.organization_memberships (id uuid primary key default gen_random_uuid(), user_id uuid, organization_id uuid, role text, is_active boolean default true);
  create table if not exists public.organization_settings (organization_id uuid primary key references public.organizations (id), notification_matrix jsonb, created_at timestamptz default now(), updated_at timestamptz default now());
  create table if not exists public.email_action_tokens (id uuid primary key default gen_random_uuid(), token_hash text not null unique, organization_id uuid not null, user_id uuid not null, entity_type text not null, entity_id uuid not null, action text not null, payload jsonb not null default '{}'::jsonb, expires_at timestamptz not null, consumed_at timestamptz, consumed_ip text, result text, created_at timestamptz not null default now());
`;
export const REQUISITIONS_MIGRATION = readFileSync(path.join("supabase", "migrations", "20261117000003_recruitment_requisitions.sql"), "utf8");
/** The pipeline's stages as a list HR edits, and the editable WhatsApp update (owner 2026-11-19). */
export const STAGES_MIGRATION = readFileSync(path.join("supabase", "migrations", "20261119000001_recruitment_stages.sql"), "utf8");
/** Interviews (owner 2026-11-19): the WhatsApp interview invite in candidate_outreach. */
export const INTERVIEWS_MIGRATION = readFileSync(path.join("supabase", "migrations", "20261119000002_recruitment_interviews.sql"), "utf8");
/** Hiring-request follow-ups (owner 2026-11-21): the "endorsed" and "still_needed" history entries. */
export const REQUISITION_FOLLOWUPS_MIGRATION = readFileSync(path.join("supabase", "migrations", "20261121000001_recruitment_requisition_followups.sql"), "utf8");
/** Owner 2026-11-24: the department head approves first; internal mobility, place in the structure, a new role title. */
export const REQUISITION_HOD_MIGRATION = readFileSync(path.join("supabase", "migrations", "20261124000001_recruitment_requisition_hod_and_fields.sql"), "utf8");
/** Owner 2026-11-24: the job application form, and bulk / automatic outreach. */
export const OUTREACH_CAMPAIGNS_MIGRATION = readFileSync(path.join("supabase", "migrations", "20261124000002_recruitment_outreach.sql"), "utf8");
/** Owner 2026-11-24: screening questions on WhatsApp, and the interview page with RSVP. */
export const SCREENING_RSVP_MIGRATION = readFileSync(path.join("supabase", "migrations", "20261124000003_recruitment_screening_rsvp.sql"), "utf8");
/** Owner 2026-11-24: assignments, documents, the LOI, handovers, the audit log, consent, saved searches, the message log. */
export const ASSIGNMENT_LOI_AUDIT_MIGRATION = readFileSync(path.join("supabase", "migrations", "20261124000004_recruitment_assignment_loi_audit.sql"), "utf8");
export const POSITION_SCREENING_MIGRATION = readFileSync(path.join("supabase", "migrations", "20261125000001_recruitment_position_screening.sql"), "utf8");
/** Connected trackers (owner 2026-11-21): Google Sheet / Excel links synced into the candidate database. */
export const TRACKERS_MIGRATION = readFileSync(path.join("supabase", "migrations", "20261121000002_candidate_tracker_connections.sql"), "utf8");
export const TRACKER_PREVIEW_MIGRATION = readFileSync(path.join("supabase", "migrations", "20261122000004_tracker_preview.sql"), "utf8");
/** The hiring flow after booking (owner 2026-11-21): interviews, scorecards, offers. */
export const HIRING_FLOW_MIGRATION = readFileSync(path.join("supabase", "migrations", "20261121000003_recruitment_hiring_flow.sql"), "utf8");

export const RESUME_SOURCING_MIGRATION = readFileSync(path.join("supabase", "migrations", "20261122000001_resume_sourcing.sql"), "utf8");

export async function freshDb(options: { identity?: boolean; resumeSourcing?: boolean; resumeFields?: boolean; stages?: boolean; interviews?: boolean; requisitionFollowups?: boolean; trackers?: boolean; hiringFlow?: boolean; callMeeting?: boolean; hrmsReview?: boolean } = {}, db = new PGlite()): Promise<PGlite> {
  await db.exec(STUBS);
  await db.exec(MIGRATION);
  await db.exec("alter table public.candidates add column updated_by uuid references auth.users(id)");
  await db.exec(TASK_AI_MODELS_MIGRATION);
  await db.exec(AI_MODELS_MIGRATION);
  await db.exec(PURGE_AI_FIX_MIGRATION);
  await db.exec(AUTO_INDEXING_MIGRATION);
  if (options.resumeFields !== false) await db.exec(RESUME_FIELDS_MIGRATION);
  await db.exec(RESUME_FILES_MIGRATION);
  if (options.resumeFields !== false) await db.exec(RESUME_LINKS_MIGRATION);
  await db.exec(RESUME_REJECTS_MIGRATION);
  if (options.resumeFields !== false) await db.exec(RESUME_EXTRACTION_MIGRATION);
  if (options.resumeFields !== false) await db.exec(RESUME_SCANS_MIGRATION);
  if (options.resumeFields !== false) await db.exec(INFERRED_FIELDS_MIGRATION);
  if (options.resumeFields !== false) await db.exec(RECRUITMENT_MIGRATION);
  if (options.resumeFields !== false) await db.exec(CALLS_MIGRATION);
  if (options.resumeFields !== false) await db.exec(OUTREACH_MIGRATION);
  if (options.resumeFields !== false) await db.exec(SOURCING_MIGRATION);
  if (options.resumeFields !== false) await db.exec(POSITION_DETAILS_MIGRATION);
  if (options.resumeFields !== false) await db.exec(CALL_ROUNDS_MIGRATION);
  if (options.resumeFields !== false && options.callMeeting !== false) await db.exec(CALL_MEETING_MIGRATION);
  if (options.resumeFields !== false) await db.exec(JD_LIBRARY_MIGRATION);
  if (options.resumeFields !== false) { await db.exec(REQUISITIONS_STUBS); await db.exec(REQUISITIONS_MIGRATION); }
  if (options.resumeFields !== false) await db.exec(readFileSync("supabase/migrations/20261218000002_candidate_resume_summary.sql", "utf8").replace(/^grant execute .* to service_role;$/gm, ""));
  if (options.resumeFields !== false && options.requisitionFollowups !== false) await db.exec(REQUISITION_FOLLOWUPS_MIGRATION);
  if (options.resumeFields !== false && options.requisitionFollowups !== false) await db.exec(REQUISITION_HOD_MIGRATION);
  if (options.resumeFields !== false && options.requisitionFollowups !== false) await db.exec(readFileSync(path.join("supabase", "migrations", "20261128000001_hiring_request_details.sql"), "utf8"));
  if (options.resumeFields !== false) await db.exec(readFileSync("supabase/migrations/20261201000004_recruitment_requisition_jd_skills.sql", "utf8"));
  if (options.resumeFields !== false) await db.exec(readFileSync("supabase/migrations/20261213000002_candidate_screening_checklist.sql", "utf8"));
  if (options.resumeFields !== false) await db.exec(readFileSync("supabase/migrations/20261213000001_requisition_manager_route.sql", "utf8"));
  if (options.resumeFields !== false && options.requisitionFollowups !== false) await db.exec(OUTREACH_CAMPAIGNS_MIGRATION);
  if (options.resumeFields !== false && options.trackers !== false) await db.exec(TRACKERS_MIGRATION);
  if (options.resumeFields !== false && options.trackers !== false) await db.exec(TRACKER_PREVIEW_MIGRATION);
  if (options.resumeFields !== false && options.hiringFlow !== false) await db.exec(HIRING_FLOW_MIGRATION);
  if (options.resumeFields !== false && options.hiringFlow !== false) await db.exec("alter table recruitment_scorecards add column panel_profile_id uuid");
  if (options.resumeFields !== false && options.hiringFlow !== false && options.requisitionFollowups !== false) await db.exec(SCREENING_RSVP_MIGRATION);
  if (options.resumeFields !== false && options.hiringFlow !== false && options.requisitionFollowups !== false) await db.exec(ASSIGNMENT_LOI_AUDIT_MIGRATION + "\n" + readFileSync(path.join("supabase", "migrations", "20261126000001_recruitment_selection_gates.sql"), "utf8"));
  if (options.resumeFields !== false && options.hiringFlow !== false && options.requisitionFollowups !== false) {
    await db.exec(readFileSync(path.join("supabase", "migrations", "20261127000001_optional_interview_scorecards.sql"), "utf8"));
    await db.exec(readFileSync(path.join("supabase", "migrations", "20261127000002_assignment_brief_attachments.sql"), "utf8"));
    await db.exec(readFileSync(path.join("supabase", "migrations", "20261128000002_recruitment_documents_and_offer_letter.sql"), "utf8"));
  }
  if (options.resumeFields !== false && options.hiringFlow !== false && options.requisitionFollowups !== false) await db.exec(POSITION_SCREENING_MIGRATION);
  if (options.resumeFields !== false && options.stages !== false) await db.exec(STAGES_MIGRATION);
  if (options.resumeFields !== false && options.stages !== false && options.interviews !== false) await db.exec(INTERVIEWS_MIGRATION);
  if (options.resumeFields !== false && options.resumeSourcing !== false) await db.exec(RESUME_SOURCING_MIGRATION);
  for (const table of ["candidate_positions", "candidate_position_members", "recruitment_requisitions", "recruitment_offers", "recruitment_interviews", "recruitment_scorecards", "recruitment_documents", "recruitment_handovers"]) {
    if ((await db.query<{ name: string | null }>("select to_regclass($1) as name", [`public.${table}`])).rows[0].name) {
      await db.exec(`alter table public.${table} add column if not exists updated_by uuid references auth.users(id)`);
    }
  }
  if (options.resumeFields !== false) await db.exec("alter table candidate_positions add column requisition_id uuid");
  if (options.resumeFields !== false) await db.exec("alter table candidate_positions add column interview_rounds text[] not null default '{}'");
  if (options.resumeFields !== false && options.requisitionFollowups !== false) await db.exec("alter table recruitment_requisitions add column fulfilment_status text not null default 'open'");
  if (options.resumeFields !== false && options.hiringFlow !== false) await db.exec("alter table recruitment_offers add column approval_started_at timestamptz, add column last_response_at timestamptz, add column unanswered_since timestamptz");
  if (options.resumeFields !== false && options.hiringFlow !== false && options.requisitionFollowups !== false) {
    await db.exec(readFileSync(path.join("supabase", "migrations", "20261129000006_recruitment_candidate_search.sql"), "utf8").replace(/grant select,insert,update,delete on public.candidate_import_reviews to service_role;/, ""));
  }
  if(options.resumeFields!==false && options.hiringFlow!==false && options.requisitionFollowups!==false) await db.exec(readFileSync('supabase/migrations/20261129000007_recruitment_workflow_completion.sql','utf8'));
  await db.exec("alter table candidate_resume_files add column if not exists extraction_confirmed_at timestamptz");
  if(options.resumeFields!==false && options.hiringFlow!==false && options.requisitionFollowups!==false) await db.exec(readFileSync('supabase/migrations/20261129000008_recruitment_reporting_integrations.sql','utf8').replace(/^grant .* to service_role;$/gm,''));
  if(options.resumeFields!==false && options.hiringFlow!==false && options.requisitionFollowups!==false) await db.exec(readFileSync('supabase/migrations/20261129000009_recruitment_final_phase_one.sql','utf8'));
  if(options.identity!==false && options.resumeFields!==false && options.hiringFlow!==false && options.requisitionFollowups!==false) {
    await db.exec(readFileSync('supabase/migrations/20261129000012_candidate_identity.sql','utf8').replace(/grant\b[^;]*\bto service_role;/gi,''));
    // Owner 2026-12-16: the faster identity lookup (same results) replaces the one above.
    await db.exec(readFileSync('supabase/migrations/20261216000003_identity_lookup_and_mail_ingest.sql','utf8').replace(/grant\b[^;]*\bto service_role;/gi,''));
  }
  await db.exec("alter table candidate_resume_files add column if not exists mail_review_required boolean not null default false, add column if not exists source_candidate_id uuid references candidates(id)");
  if(options.identity!==false && options.resumeFields!==false && options.hiringFlow!==false && options.requisitionFollowups!==false)await db.exec(readFileSync('supabase/migrations/20261129000016_candidate_enrichment.sql','utf8').replace(/grant\b[^;]*\bto service_role;/gi,'')).then(()=>db.exec(readFileSync('supabase/migrations/20261216000005_candidate_profile_text_cache.sql','utf8').replace(/grant\b[^;]*\bto service_role;/gi,''))); // Owner 2026-12-16: stored profile text for search
  if (options.identity !== false && options.resumeFields !== false && options.hiringFlow !== false && options.requisitionFollowups !== false) {
    await db.exec(readFileSync("supabase/migrations/20261201000001_recruitment_application_responses.sql", "utf8").replace(/grant\b[^;]*\bto service_role;/gi, ""));
    await db.exec(readFileSync("supabase/migrations/20261201000006_recruitment_application_resumes.sql", "utf8").replace(/grant\b[^;]*\bto service_role;/gi, ""));
  }
  if (options.resumeFields !== false && options.requisitionFollowups !== false && options.stages !== false) {
    const hr = readFileSync("supabase/migrations/20260910000001_hr_ticketing_module.sql", "utf8");
    await db.exec(hr.slice(hr.indexOf("CREATE TABLE IF NOT EXISTS public.employee_profiles"), hr.indexOf("-- 2. HR Ticket Categories Master")));
    await db.exec("alter table users add column if not exists deleted_at timestamptz; alter table employee_profiles add column if not exists department_id uuid; create table if not exists properties(id uuid primary key, organization_id uuid); create table if not exists property_memberships(user_id uuid, property_id uuid, organization_id uuid, role text, is_active boolean default true)");
    await db.exec(readFileSync("supabase/migrations/20261206000001_recruitment_org_workflow.sql", "utf8").replace(/^grant execute .* to service_role;$/gm,""));
    await db.exec("create table if not exists departments(id uuid primary key default gen_random_uuid(), name text, code text, is_active boolean default true); alter table properties add column if not exists name text, add column if not exists city text, add column if not exists deleted_at timestamptz, add column if not exists is_active boolean default true");
    await db.exec(readFileSync("supabase/migrations/20261206000011_requisition_form_settings.sql","utf8").replace(/^grant execute .* to service_role;$/gm,""));
    await db.exec(readFileSync("supabase/migrations/20261204000003_recruitment_removal_enrichment.sql","utf8"));
    if (options.hiringFlow !== false) await db.exec(readFileSync('supabase/migrations/20261206000016_recruitment_workflow_completion.sql','utf8').replace(/^grant .* to service_role;$/gm,''));
    if (options.hrmsReview !== false) await db.exec(readFileSync("supabase/migrations/20261206000012_hrms_review_workflow.sql","utf8").replace(/^grant execute .* to service_role;$/gm,""));
  }
  if (options.resumeFields !== false && options.hiringFlow !== false) {
    const outbox = readFileSync("supabase/migrations/20260721000001_event_outbox.sql", "utf8");
    await db.exec(outbox.slice(0, outbox.indexOf("-- Generic function")));
    await db.exec(readFileSync("supabase/migrations/20261217000004_recruitment_hr_rules.sql","utf8").replace(/^grant .* to service_role;$/gm,""));
    await db.exec(readFileSync("supabase/migrations/20261218000001_interview_notification_options.sql","utf8"));
  }
  if (options.hiringFlow !== false) await db.exec(readFileSync("supabase/migrations/20261218000002_dashboard_scorecard_dismissal.sql","utf8"));
  return db;
}

/** A 3-dim vector pointing mostly along `axis`, in the app's "[...]" format. */
export const vec = (axis: number) => `[${[0, 1, 2].map((i) => (i === axis ? 1 : 0.05)).join(",")}]`;

export async function installScreeningWorkflow(db:PGlite) {
  // The smaller recruitment fixture omits job posting sources and Supabase's service role.
  await db.exec("alter table recruitment_application_links add column if not exists posting_source text");
  const sql=readFileSync("supabase/migrations/20261206000013_recruitment_screening_and_reports.sql","utf8");
  await db.exec(sql.replace("add column screening_completed_at","add column if not exists screening_completed_at").replace(/^grant execute .* to service_role;$/gm,""));
}
