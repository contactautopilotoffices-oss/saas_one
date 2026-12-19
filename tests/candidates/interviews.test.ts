import {dispatchAlerts,leadership} from '../../backend/lib/candidates/leadership';
import { readFileSync } from 'node:fs';
/**
 * Schedule interview (owner 2026-11-19; migration 20261119000002): the video meeting made for an online interview,
 * the recording made for an in-person one ("Record interview"), the history entry, the optional stage move, the invites only where HR ticked (WhatsApp recorded in
 * candidate_outreach, emails), never to a blacklisted person, and the notes read back. The meeting, WhatsApp and email
 * are fakes: no test here can message anyone.
 */
import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";

import type { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";

import { listActions, resetHistoryCheck, setBlacklist } from "../../backend/lib/candidates/actions";
import type { PipelineDeps } from "../../backend/lib/callInsights/pipeline";
import { listCalls, retryCall } from "../../backend/lib/candidates/calls";
import { ensureInterviewAnalysis, mapInterviewRoundToCallRound, resetInterviewAnalysisChecks, segmentsFromMeetingTranscript } from "../../backend/lib/candidates/interview-analysis";
import { interviewPanelPeople, inviteInterviewInterviewer, istLabel, listInterviews, scheduleInterview, startInterviewRecording, type InterviewDeps } from "../../backend/lib/candidates/interviews";
import { addMembers, createPosition, listMembers } from "../../backend/lib/candidates/positions";
import { createRecord } from "../../backend/lib/candidates/records";
import type { CallInsights } from "../../backend/lib/candidates/types";

import { freshDb,installScreeningWorkflow } from "./db-stub";
import { guestScorecardContext, shareScorecard, submitScorecard } from "../../backend/lib/candidates/hiring";
import { deliverInterviewReports } from '../../backend/lib/candidates/interview-feedback';
import { fileInterview } from '../../backend/lib/candidates/hiring';
import { SCORECARD_SKILLS } from "../../backend/lib/candidates/types";
import { pgliteSupabase } from "./pglite-supabase";

const ORG = "00000000-0000-0000-0000-00000000000a";
const USER = "00000000-0000-0000-0000-000000000001";
const PRIYA = "00000000-0000-0000-0000-000000000002";
const NOMAIL = "00000000-0000-0000-0000-000000000003";
const MEETING = "00000000-0000-0000-0000-0000000000aa";
const RECORDING = "00000000-0000-0000-0000-0000000000bb";
const ME = { id: USER, name: "Roohi" };
/** Thursday 2026-11-19, 11:00 IST. */
const NOW = () => new Date("2026-11-19T05:30:00Z");

function fakes() {
  const log = { meetings: [] as unknown[], whatsapp: [] as { phone: string; campaignName: string; templateParams: string[]; userName?: string }[], emails: [] as { to: string; subject: string; html: string }[] };
  const deps: InterviewDeps = {
    async createMeeting(userId, input) {
      log.meetings.push({ userId, ...input });
      return input.kind === "online" ? { id: MEETING, joinPath: "/guest/secret-link" } : { id: RECORDING, joinPath: null };
    },
    async sendWhatsApp(o) { log.whatsapp.push(o); return { success: true, providerReference: "wa-1" }; },
    async sendEmail(to, subject, html) { log.emails.push({ to, subject, html }); },
    appUrl: "https://app.example.com",
    now: NOW,
  };
  return { deps, log };
}

describe("schedule interview", () => {
  let db: PGlite;
  let client: SupabaseClient;
  let positionId: string;
  let farah: { id: string; candidateId: string };

  before(async () => {
    db = await freshDb();
    await db.query("insert into public.organizations (id) values ($1)", [ORG]);
    for (const id of [USER, PRIYA, NOMAIL]) await db.query("insert into auth.users (id) values ($1)", [id]);
    await db.query("insert into public.users (id, full_name, email) values ($1, 'Priya Shah', 'priya@example.com'), ($2, 'Kunal Rao', null)", [PRIYA, NOMAIL]);
    await db.query("insert into organization_memberships (organization_id,user_id,role) values ($1,$2,'member'),($1,$3,'member')", [ORG, PRIYA, NOMAIL]);
    // The Meeting Assistant's table, as far as the interviews list and automatic analysis read it.
    await db.exec("create table public.meeting_note_tasks(meeting_id uuid, title text, position integer default 0, status text default 'draft')");
    await db.exec("create table public.meeting_notes (id uuid primary key, purpose text, status text, transcript jsonb, summary jsonb, duration_seconds integer, stt jsonb, meeting_date text, workspace text, kind text, attendee_ids uuid[] not null default '{}', scheduled_for timestamptz, created_by uuid, updated_at timestamptz, lease_until timestamptz)");
    await db.exec(readFileSync('supabase/migrations/20261126000004_interview_analysis_consent.sql', 'utf8'));
    await db.exec("create role service_role");
    await db.exec(readFileSync('supabase/migrations/20261130000002_recruitment_add_interviewer.sql', 'utf8'));
    await db.exec("alter table users add column user_photo_url text; alter table candidates add column if not exists do_not_contact_at timestamptz; alter table meeting_notes add column extra_names text[] default '{}'");
    await db.exec(readFileSync('supabase/migrations/20261205000002_recruitment_employee_directory.sql', 'utf8'));
    await db.query("insert into employee_profiles(organization_id,user_id,employee_code,first_name,last_name) values ($1,$2,'P','Priya','Shah'), ($1,$3,'K','Kunal','Rao')", [ORG, PRIYA, NOMAIL]);
    await installScreeningWorkflow(db);
    client = pgliteSupabase(db);
    positionId = (await createPosition(client, ORG, ME, { title: "Assistant Manager – Accounts", location: "Vadodara", interviewRounds: ["HR"] })).id;
    const { record } = await createRecord(client, ORG, USER, { fullName: "Farah Naik", phone: "9876500002", email: "farah@example.com", role: "Accountant" });
    farah = { id: record.id, candidateId: record.candidateId };
    await addMembers(client, ORG, ME, positionId, [farah.id]);
    await db.query("update candidate_position_members set stage='screening_pending' where organization_id=$1 and position_id=$2 and application_id=$3",[ORG,positionId,farah.id]);
    await completeScreeningReview(client, ORG, ME, (await client.from("candidate_position_members").select("id").eq("organization_id", ORG).eq("position_id", positionId).eq("application_id", farah.id).single()).data!.id, { note: "Screened", currentAnnualCtc: null, expectedAnnualCtc: null });
  });
  beforeEach(() => { resetHistoryCheck(); resetInterviewAnalysisChecks(); });
  after(async () => {
    await db.close();
  });

  it("says the time the way people read it", () => {
    assert.equal(istLabel("2026-11-21T11:00"), "Sat, 21 Nov 2026 at 11:00 am (IST)");
  });

  it("schedules a directory-only interviewer and accepts one score from their guest link", async () => {
    const guest = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const other = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    await db.query("insert into organizations(id) values ($1)", [other]);
    await db.query("insert into employee_profiles(id,organization_id,employee_code,first_name,last_name,email,is_active) values ($1,$2,'E98','Nirupam','Lahiri','nirupam@example.test',null)", [guest, ORG]);
    assert.ok((await interviewPanelPeople(client, ORG)).some(p => p.id === guest && p.name === 'Nirupam Lahiri' && p.guest));
    assert.deepEqual(await interviewPanelPeople(client, other), []);
    const { deps, log } = fakes();
    const { record } = await createRecord(client, ORG, USER, { fullName: "Guest panel candidate", email: "guestpanel@example.test" });
    await addMembers(client, ORG, ME, positionId, [record.id]);
    await db.query("update candidate_position_members set stage='screening_pending' where organization_id=$1 and position_id=$2 and application_id=$3",[ORG,positionId,record.id]);
    deps.createMeeting = async (_user, input) => { log.meetings.push(input); return { id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', joinPath: '/guest/other-meeting' }; };
    await completeScreeningReview(client,ORG,ME,(await listMembers(client,ORG,positionId)).find(m=>m.candidateId===record.candidateId)!.id,{note:'Reviewed'});
    const delivery = { ...deps, now: () => new Date(), scorecardLink: async () => { throw Error('Guest has no app account'); } };
    const { interview } = await scheduleInterview(client, ORG, ME, { applicationId: record.id, positionId, round: 'Director',
      mode: 'online', at: '2027-01-12T14:00', interviewerIds: [guest], notify: { interviewers: true } }, { ...delivery, now: NOW });
    assert.deepEqual((log.meetings[0] as { attendeeIds: string[] }).attendeeIds, []);
    assert.equal(log.emails[0].to, 'nirupam@example.test');
    assert.match(log.emails[0].html, /scorecards\/guest\./);
    const card = interview.scorecards![0];
    const copy = async () => {
      const { url } = await shareScorecard(client, ORG, card.id, 'copy', delivery);
      return url!.split('/').pop()!;
    };
    const token = await copy();
    const otherToken = await copy();
    assert.equal((await guestScorecardContext(client, token))?.cardId, card.id);
    assert.equal(await guestScorecardContext(client, token + 'x'), null);
    const values = { ratings: Object.fromEntries(SCORECARD_SKILLS.map(k => [k, 4])), overall: 4, recommendation: 'proceed' };
    await assert.rejects(submitScorecard(client, card.id, values), { status: 403 });
    await db.query("update recruitment_guest_scorecard_links set expires_at=now()-interval '1 day' where token_hash<>''");
    assert.equal(await guestScorecardContext(client, otherToken), null);
    const freshToken = await copy();
    await db.query("update recruitment_interviews set status='cancelled' where id=$1", [interview.followUpId]);
    assert.equal(await guestScorecardContext(client, freshToken), null);
    await assert.rejects(submitScorecard(client, card.id, values, new Date(), freshToken));
    await db.query("update recruitment_interviews set status='scheduled' where id=$1", [interview.followUpId]);
    const scores = await Promise.allSettled([freshToken, await copy()].map(t => submitScorecard(client, card.id, values, new Date(), t)));
    assert.equal(scores.filter(r => r.status === 'fulfilled').length, 1);
    assert.equal(await guestScorecardContext(client, freshToken), null);
    assert.equal((await db.query<{ overall: number }>("select overall from recruitment_scorecards where id=$1", [card.id])).rows[0].overall, 4);

    const later = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
    await db.query("insert into employee_profiles(id,organization_id,employee_code,first_name,last_name,email) values ($1,$2,'E99','Second','Reviewer','later@example.test')",[later, ORG]);
    await db.query("insert into meeting_notes(id,purpose,status,workspace,kind) values ($1,'interview','scheduled','hr','online')", [interview.meetingId]);
    assert.equal((await inviteInterviewInterviewer(client, ORG, ME, interview.followUpId!, { interviewerId: later }, delivery)).ok, true);
    const laterToken = /scorecards\/(guest\.[A-Za-z0-9_-]+)/.exec(log.emails.at(-1)!.html)![1];
    assert.ok(await guestScorecardContext(client, laterToken));
    const meeting = (await db.query<{attendee_ids:string[];extra_names:string[]}>("select attendee_ids,extra_names from meeting_notes where id=$1", [interview.meetingId])).rows[0];
    assert.deepEqual(meeting.extra_names, ['Second Reviewer']);
    assert.deepEqual(meeting.attendee_ids, []);
    await db.query("insert into users(id,full_name) values ($1,'Second Reviewer')", [USER]);
    await db.query("update employee_profiles set user_id=$1 where id=$2", [USER,later]);
    assert.equal(await guestScorecardContext(client, laterToken), null);
    assert.ok((await db.query<{interviewer_ids:string[]}>("select interviewer_ids from recruitment_interviews where id=$1", [interview.followUpId])).rows[0].interviewer_ids.includes(USER));
    await db.query("insert into properties(id,organization_id) values ($1,$2)", [later,ORG]);
    await db.query("insert into property_memberships(property_id,user_id,role) values ($1,$2,'staff')", [later,USER]);
    await db.query("update employee_profiles set organization_id=null where id=$1", [later]);
    assert.ok((await interviewPanelPeople(client, ORG)).some(p => p.id === USER && !p.guest));
    assert.deepEqual(await interviewPanelPeople(client, other), []);
  });

  it("rejects an unknown additional recipient before creating the meeting", async () => {
    const {deps,log} = fakes();
    const unknown = crypto.randomUUID();
    await assert.rejects(scheduleInterview(client, ORG, ME, {
      applicationId: farah.id, positionId, round: "L1", at: "2026-11-21T11:00", mode: "online",
      interviewerIds: [PRIYA], leadershipIds: [unknown], leadershipOptions: {extraIds: [unknown]},
      notify: { whatsapp: false, email: false, interviewers: true },
    }, deps), /Interview recipients changed/);
    assert.equal(log.meetings.length, 0);
  });

  it("makes the video call, files the interview, moves the person and sends only the invites ticked", async () => {
    const { deps, log } = fakes();
    const { interview, sent } = await scheduleInterview(client, ORG, ME, {
      applicationId: farah.id, positionId, round: "L1", at: "2026-11-21T11:00", mode: "online",
      interviewerIds: [PRIYA, NOMAIL], note: "Check Tally and GST returns", moveTo: "l1_pending",
      notify: { whatsapp: true, email: true, interviewers: true },
    }, deps);

    // The meeting: the interviewers picked (unknown ids dropped), the candidate's name for the notes, the time in UTC.
    assert.deepEqual(log.meetings, [{ userId: USER, title: "Interview: Farah Naik · L1 · Assistant Manager – Accounts", attendeeIds: [PRIYA, NOMAIL], extraNames: ["Farah Naik"], kind: "online", scheduledFor: "2026-11-21T05:30:00.000Z" }]);
    assert.deepEqual([interview.round, interview.at, interview.mode, interview.meetingId, interview.joinUrl, interview.interviewers, interview.note],
      ["L1", "2026-11-21T11:00", "online", MEETING, "https://app.example.com/guest/secret-link", "Priya Shah, Kunal Rao", "Check Tally and GST returns"]);
    assert.equal((await listMembers(client, ORG, positionId))[0].stage, "l1_pending");

    // WhatsApp (owner 2026-11-24): HR's invite template, its last parameter the interview's own page (the job, the
    // company profile, the guidelines, the video link and Yes / No), recorded with the interview.
    assert.equal(log.whatsapp.length, 1);
    const [wa] = log.whatsapp;
    assert.deepEqual([wa.phone, wa.campaignName, wa.userName], ["919876500002", "hr_candidate_interview_invite_v3", "Farah Naik"]);
    assert.equal(wa.templateParams.length,5);
    assert.deepEqual(wa.templateParams.slice(0, 4), ["Farah", "Assistant Manager – Accounts", "Autopilot Offices", "Sat, 21 Nov 2026 at 11:00 am (IST)"]);
    assert.match(wa.templateParams[4], /^https:\/\/app\.example\.com\/interview\/[A-Za-z0-9_-]{32}$/);
    const [row] = (await db.query<{ kind: string; status: string; interview_id: string | null }>("select kind, status, interview_id from public.candidate_outreach")).rows;
    assert.deepEqual([row.kind, row.status, typeof row.interview_id], ["interview_invite", "sent", "string"]);

    // Email: the candidate, and the interviewer who has an address; the one without is reported, not skipped silently.
    assert.deepEqual(log.emails.map((e) => e.to).sort(), ["farah@example.com", "priya@example.com"]);
    assert.match(log.emails[0].html, /guest\/secret-link/);
    assert.deepEqual(sent.map((s) => [s.to, s.channel, s.name, s.ok]), [
      ["candidate", "whatsapp", "Farah Naik", true], ["candidate", "email", "Farah Naik", true],
      ["interviewer", "email", "Priya Shah", true], ["interviewer", "email", "Kunal Rao", false],
    ]);

    const history = await listActions(client, ORG, farah.candidateId);
    assert.ok(history.some((a) => a.action === "outreach_sent" && a.toValue === "Interview invite: L1"));
    assert.ok(history.some((a) => a.action === "stage_change" && a.toValue === "L1 Pending"));
    const entry = history.find((a) => a.action === "remark" && a.meta.kind === "interview")!;
    assert.deepEqual([entry.toValue, entry.meta.meetingId, entry.meta.mode, entry.positionId], ["Interview scheduled", MEETING, "online", positionId]);
  });

  it("sends nothing it was not asked to, and an in-person interview has no call", async () => {
    const { deps, log } = fakes();
    const { interview, sent } = await scheduleInterview(client, ORG, ME, {
      applicationId: farah.id, positionId, round: "L2", at: "2026-11-24T15:30", mode: "in_person", venue: "3rd floor, Alkapuri, Vadodara",
      notify: { whatsapp: false, email: false, interviewers: false },
    }, deps);
    assert.deepEqual([log.meetings.length, log.whatsapp.length, log.emails.length, sent.length], [0, 0, 0, 0]);
    assert.deepEqual([interview.meetingId, interview.joinUrl, interview.venue], [null, null, "3rd floor, Alkapuri, Vadodara"]);
  });

  it("adds a panel member to the original booking and can retry their personal invite", async () => {
    const { deps, log } = fakes();
    const { record } = await createRecord(client, ORG, USER, { fullName: "Anu Rao", phone: "9876500011", role: "Accountant" });
    await addMembers(client, ORG, ME, positionId, [record.id]);
    await db.query("update candidate_position_members set stage='screening_pending' where organization_id=$1 and position_id=$2 and application_id=$3",[ORG,positionId,record.id]);
    const member = (await listMembers(client, ORG, positionId)).find(m => m.applicationId === record.id)!;
    await completeScreeningReview(client, ORG, ME, member.id, { note: "Screened", currentAnnualCtc: null, expectedAnnualCtc: null });
    const meetingId = "00000000-0000-0000-0000-0000000000ab";
    deps.createMeeting = async () => ({ id: meetingId, joinPath: "/guest/original-link" });
    const { interview } = await scheduleInterview(client, ORG, ME, {
      applicationId: record.id, positionId, round: "L1", at: "2026-12-01T11:00", mode: "online", interviewerIds: [NOMAIL],
    }, deps);
    const id = interview.followUpId!;
    const at = "2026-12-01T05:30:00.000Z";
    await db.query(`insert into meeting_notes (id, purpose, status, workspace, kind, attendee_ids, scheduled_for, lease_until)
      values ($1, 'interview', 'scheduled', 'hr', 'online', array[$2::uuid], $3, now() + interval '1 minute')`, [meetingId, NOMAIL, at]);
    const add = () => inviteInterviewInterviewer(client, ORG, ME, id, { interviewerId: PRIYA }, deps);

    await db.query("update organization_memberships set is_active=false where organization_id=$1 and user_id=$2", [ORG, PRIYA]);
    assert.ok(!(await interviewPanelPeople(client, ORG)).some(p => p.id === PRIYA));
    assert.equal((await interviewPanelPeople(client, ORG, true)).find(p => p.id === PRIYA)?.inactiveRole, 'member');
    await assert.rejects(add(), /active interviewer in this organization/);
    await assert.rejects(scheduleInterview(client, ORG, ME, {applicationId: record.id, positionId, round: 'HR', mode: 'in_person',
      at: '2026-12-02T11:00', interviewerIds: [PRIYA]}, deps), /interviewer is unavailable/);
    await db.query("update organization_memberships set is_active=true where organization_id=$1 and user_id=$2", [ORG, PRIYA]);
    deps.scorecardLink = async () => null;
    const conflictingMeeting = "00000000-0000-0000-0000-0000000000ac";
    await db.query("insert into meeting_notes (id, status, attendee_ids, scheduled_for) values ($1, 'scheduled', array[$2::uuid], $3)", [conflictingMeeting, PRIYA, at]);
    await assert.rejects(add(), /interviewer already has a booking/);
    await db.query("update meeting_notes set status = 'ready' where id = $1", [conflictingMeeting]);
    await assert.rejects(add(), /video call is unavailable or busy/);
    const refresh = async () => (await listInterviews(client, ORG, record.candidateId, deps.appUrl)).find(i => i.followUpId === id)!;
    assert.deepEqual((await refresh()).interviewerIds, [NOMAIL]);
    await db.query("update meeting_notes set lease_until = null where id = $1", [meetingId]);

    assert.equal((await add()).ok, false);
    const saved = await refresh();
    assert.deepEqual([saved.at, saved.status, saved.meetingId, saved.joinUrl, saved.interviewerIds, saved.interviewers],
      [interview.at, "scheduled", meetingId, interview.joinUrl, [NOMAIL, PRIYA], "Kunal Rao, Priya Shah"]);
    assert.equal(saved.scorecards?.length, 2);
    const card = saved.scorecards?.find(c => c.panelName === "Priya Shah");
    assert.ok(card);
    const [meeting] = (await db.query<{ attendee_ids: string[]; scheduled_for: Date }>("select attendee_ids, scheduled_for from meeting_notes where id = $1", [meetingId])).rows;
    assert.deepEqual([meeting.attendee_ids, meeting.scheduled_for.toISOString()], [[NOMAIL, PRIYA], at]);
    assert.equal(log.emails.length, 0);
    await assert.rejects(add(), /already assigned/);

    deps.scorecardLink = async (org, target) => {
      assert.deepEqual([org, target.id, target.userId, target.interviewId], [ORG, card.id, PRIYA, id]);
      return "https://app.example.com/api/candidates/scorecards/personal-token";
    };
    let calendar = "";
    const sendEmail = deps.sendEmail;
    deps.sendEmail = async (to, subject, html, attachments) => {
      calendar = attachments?.[0]?.content.toString() ?? "";
      await sendEmail(to, subject, html);
    };
    assert.equal((await inviteInterviewInterviewer(client, ORG, ME, id, { scorecardId: card.id }, deps)).ok, true);
    assert.deepEqual(log.emails.map(e => e.to), ["priya@example.com"]);
    assert.match(log.emails[0].html, /guest\/original-link/);
    assert.match(log.emails[0].html, /scorecards\/personal-token/);
    assert.ok(calendar.includes(`UID:${id}@autopilot.local`));
    assert.ok(calendar.includes("DTSTART:20261201T053000Z"));

    const room = fakes();
    room.deps.scorecardLink = async () => "https://app.example.com/api/candidates/scorecards/room-token";
    const inPerson = (await scheduleInterview(client, ORG, ME, {
      applicationId: record.id, positionId, round: "L2", at: "2026-12-02T11:00", mode: "in_person", venue: "Meeting room 3",
    }, room.deps)).interview;
    assert.equal((await inviteInterviewInterviewer(client, ORG, ME, inPerson.followUpId!, { interviewerId: PRIYA }, room.deps)).ok, true);
    assert.deepEqual(room.log.emails.map(e => e.to), ["priya@example.com"]);
    assert.match(room.log.emails[0].html, /Meeting room 3/);
    assert.match(room.log.emails[0].html, /scorecards\/room-token/);
    await startInterviewRecording(client, ORG, ME, { interviewId: inPerson.id, candidateId: record.candidateId }, room.deps);
    assert.deepEqual(room.log.meetings, [{ userId: USER, title: "Interview: Anu Rao · L2 · Assistant Manager – Accounts", attendeeIds: [PRIYA], extraNames: ["Anu Rao"], kind: "room" }]);
  });

  it("refuses a bad form, a past time, someone not in the position, and makes nothing when the call cannot be made", async () => {
    const { deps } = fakes();
    const base = { applicationId: farah.id, positionId, round: "L1", at: "2026-11-21T11:00", mode: "online" };
    await assert.rejects(scheduleInterview(client, ORG, ME, { ...base, at: "tomorrow" }, deps), /date and time/);
    await assert.rejects(scheduleInterview(client, ORG, ME, { ...base, at: "2026-11-18T11:00" }, deps), /in the past/);
    await assert.rejects(scheduleInterview(client, ORG, ME, { ...base, at: "2026-11-19T10:59" }, deps), /in the past/);
    await assert.rejects(scheduleInterview(client, ORG, ME, { ...base, round: " " }, deps), /which round/);
    await assert.rejects(scheduleInterview(client, ORG, ME, { ...base, round: "Unlisted round" }, deps), /interview plan/);
    await assert.rejects(scheduleInterview(client, ORG, ME, { ...base, mode: "phone" }, deps), /./);
    // Owner 2026-11-19: no hybrid.
    await assert.rejects(scheduleInterview(client, ORG, ME, { ...base, mode: "hybrid" }, deps), /./);
    const other = (await createPosition(client, ORG, ME, { title: "Other role" })).id;
    await assert.rejects(scheduleInterview(client, ORG, ME, { ...base, positionId: other }, deps), /no longer in that position/);

    const before = (await listActions(client, ORG, farah.candidateId)).length;
    const broken: InterviewDeps = { ...deps, async createMeeting() { throw new Error("Online meetings are not set up yet."); } };
    await assert.rejects(scheduleInterview(client, ORG, ME, { ...base, at: "2026-11-21T13:00" }, broken), /not set up/);
    assert.equal((await listActions(client, ORG, farah.candidateId)).length, before);
  });

  it("never messages a blacklisted person", async () => {
    const { record } = await createRecord(client, ORG, USER, { fullName: "Ganesh P", phone: "9876500003", email: "g@example.com", role: "Accountant" });
    await addMembers(client, ORG, ME, positionId, [record.id]);
    await db.query("update candidate_position_members set stage='screening_pending' where organization_id=$1 and position_id=$2 and application_id=$3",[ORG,positionId,record.id]);
    await completeScreeningReview(client, ORG, ME, (await client.from("candidate_position_members").select("id").eq("organization_id", ORG).eq("position_id", positionId).eq("application_id", record.id).single()).data!.id, { note: "Screened", currentAnnualCtc: null, expectedAnnualCtc: null });
    await setBlacklist(client, ORG, ME, record.candidateId, { reason: "asked_not_to_contact" });
    const { deps, log } = fakes();
    const { sent } = await scheduleInterview(client, ORG, ME, {
      applicationId: record.id, positionId, round: "L1", at: "2026-11-21T12:00", mode: "online", notify: { whatsapp: true, email: true, interviewers: false },
    }, deps);
    assert.deepEqual([log.whatsapp.length, log.emails.length], [0, 0]);
    assert.ok(sent.every((s) => !s.ok && /blacklisted/.test(s.note ?? "")));
  });

  it("records an in-person interview from Recruitment, once, and hands back a recording still going", async () => {
    const { deps, log } = fakes();
    const [inPerson, online] = await listInterviews(client, ORG, farah.candidateId, "");
    assert.deepEqual([inPerson.mode, inPerson.meetingId, online.mode], ["in_person", null, "online"]);
    await assert.rejects(startInterviewRecording(client, ORG, ME, { candidateId: farah.candidateId, interviewId: online.id }, deps), /use Join call/);

    const started = await startInterviewRecording(client, ORG, ME, { candidateId: farah.candidateId, interviewId: inPerson.id }, deps);
    assert.deepEqual(started, { meetingId: RECORDING, title: "Interview: Farah Naik · L2 · Assistant Manager – Accounts" });
    assert.deepEqual(log.meetings, [{ userId: USER, title: started.title, attendeeIds: [], extraNames: ["Farah Naik"], kind: "room" }]);
    assert.equal((await listInterviews(client, ORG, farah.candidateId, ""))[0].meetingId, RECORDING);

    // Still recording: the same one comes back. Done: no second recording.
    await db.query("insert into public.meeting_notes (id, status, summary) values ($1, 'recording', null)", [RECORDING]);
    assert.equal((await startInterviewRecording(client, ORG, ME, { candidateId: farah.candidateId, interviewId: inPerson.id }, deps)).meetingId, RECORDING);
    assert.equal(log.meetings.length, 1);
    await db.query("update public.meeting_notes set status = 'ready', summary = $2 where id = $1", [RECORDING, JSON.stringify({ summary: "Calm, clear on GST.", decisions: [], openQuestions: [] })]);
    await assert.rejects(startInterviewRecording(client, ORG, ME, { candidateId: farah.candidateId, interviewId: inPerson.id }, deps), /already recorded/);
  });

  it("shows each interview with its meeting's notes once written", async () => {
    await db.query("insert into public.meeting_notes (id, purpose, status, summary) values ($1, 'interview', 'ready', $2)", [MEETING, JSON.stringify({ summary: "Strong on GST.", decisions: ["Move to L2"], openQuestions: ["Notice period?"], notes: [] })]);
    const list = await listInterviews(client, ORG, farah.candidateId, "https://app.example.com");
    assert.deepEqual(list.map((i) => [i.round, i.meeting?.status ?? null]), [["L2", "ready"], ["L1", "ready"]]);
    assert.equal(list[0].meeting?.summary?.summary, "Calm, clear on GST.");
    assert.deepEqual(list[1].meeting?.summary, { summary: "Strong on GST.", decisions: ["Move to L2"], openQuestions: ["Notice period?"] });
    assert.equal(list[1].positionTitle, "Assistant Manager – Accounts");
    await db.query("insert into meeting_note_tasks(meeting_id,title) values($1,'Confirm availability')",[list[1].meetingId]);
    const {interviewFeedback} = await import('../../backend/lib/candidates/interview-feedback');
    const before = await interviewFeedback(client, ORG, farah.candidateId, list[1].followUpId!, false);
    assert.equal(before.notes?.summary, 'Strong on GST.');
    assert.deepEqual(before.notes.actions, ['Confirm availability']);
    assert.equal(before.analysis,null);
  });

  it("maps interview rounds/transcripts and automatically creates one Call Insights analysis per interview meeting", async () => {
    assert.equal(mapInterviewRoundToCallRound("L1"), "round_1");
    assert.equal(mapInterviewRoundToCallRound("L2"), "round_2");
    assert.equal(mapInterviewRoundToCallRound("Director Round"), "round_3");
    assert.equal(mapInterviewRoundToCallRound("Screening"), "screening");
    assert.equal(mapInterviewRoundToCallRound("HR / Salary"), "hr_offer");

    const converted = segmentsFromMeetingTranscript([
      { speaker: "Priya Shah", start: 4, end: 12, text: "Walk me through GST reconciliation." },
      { speaker: "Farah Naik", start: 13, end: 30, text: "I reconcile GSTR-2B in Tally weekly." },
    ]);
    assert.equal(converted.segments.length, 2);
    assert.match(converted.text, /^Priya Shah: Walk me through GST/);

    const dedicatedMeeting = "00000000-0000-0000-0000-0000000000dd";
    const { deps } = fakes();
    await scheduleInterview(client, ORG, ME, {
      applicationId: farah.id, positionId, round: "L1", at: "2026-11-25T11:00", mode: "online",
      notify: { whatsapp: false, email: false, interviewers: false },
    }, { ...deps, createMeeting: async () => ({ id: dedicatedMeeting, joinPath: "/guest/l1-link" }) });

    await db.query(
      "insert into public.meeting_notes (id, purpose, status, transcript, duration_seconds, stt, meeting_date) values ($1, 'interview', 'ready', $2, 600, $3, '2026-11-25')",
      [dedicatedMeeting, JSON.stringify([{ speaker: "Priya Shah", start: 4, end: 12, text: "Walk me through GST reconciliation." }, { speaker: "Farah Naik", start: 13, end: 30, text: "I reconcile GSTR-2B in Tally weekly." }]), JSON.stringify({ provider: "sarvam" })],
    );
    const sample: CallInsights = {
      overallSentiment: "positive",
      sentimentConfidence: "high",
      interestLevel: "high",
      summary: "Strong GST reconciliation specifics; ready for L2.",
      suggestedNextStep: "Move to L2",
      timeline: [{ sentiment: "positive", note: "Clear GST walkthrough", startSeconds: 0, endSeconds: 30, share: 10 }],
      concerns: [],
      redFlags: [],
      facts: {
        currentInhand: { value: null, quote: null, at: null },
        expectedInhand: { value: null, quote: null, at: null },
        noticePeriodDays: { value: 30, quote: "Thirty days notice", at: 28 },
        location: { value: "Vadodara", quote: "Vadodara works", at: 29 },
        reasonForChange: { value: null, quote: null, at: null },
      },
      language: "English",
      answers: [{ topic: "GST reconciliation", verdict: "clear", note: "Gave GSTR-2B cadence", quote: "I reconcile GSTR-2B in Tally weekly.", at: 13 }],
      notCovered: ["TDS"],
      nextRoundQuestions: ["How do you handle TDS mismatches?"],
    };
    let runs = 0;
    const quietRun: NonNullable<PipelineDeps["withRun"]> = async (_opts, fn) => {
      const handle = { id: null, seq: 0, async end() {}, async ok() {}, async fail() {} };
      const report = await fn(async () => handle);
      return report.result ?? null;
    };
    const pipeline: PipelineDeps = {
      withRun: quietRun,
      analyse: async (ctx) => {
        runs++;
        assert.equal(ctx.round, ctx.transcript.includes("GST") ? "round_1" : "round_2");
        return { result: sample, model: "test-model", usage: { input: 100, output: 50 } };
      },
    };
    assert.equal(await ensureInterviewAnalysis(client, dedicatedMeeting, { orgId: USER, pipeline }), null);
    assert.equal(runs, 0);
    const first = await ensureInterviewAnalysis(client, dedicatedMeeting, { orgId: ORG, pipeline });
    const second = await ensureInterviewAnalysis(client, dedicatedMeeting, { orgId: ORG, pipeline });
    assert.equal(first?.status, "done");
    assert.equal(second?.id, first?.id);
    assert.equal(runs, 1);

    // In-person recording (`interview_recording` pointing to L2) also gets analysed.
    await db.query(
      "update public.meeting_notes set purpose = 'interview', transcript = $2, duration_seconds = 300 where id = $1",
      [RECORDING, JSON.stringify([{ speaker: null, start: 0, end: 15, text: "Walked through monthly close." }])],
    );
    const rec = await ensureInterviewAnalysis(client, RECORDING, { orgId: ORG, pipeline });
    assert.equal(rec?.status, "done");

    // Non-interview meetings are ignored.
    const otherMeeting = "00000000-0000-0000-0000-0000000000cc";
    await db.query("insert into public.meeting_notes (id, purpose, status, transcript) values ($1, null, 'ready', $2)", [otherMeeting, JSON.stringify([{ speaker: null, start: 0, end: 5, text: "General standup" }])]);
    assert.equal(await ensureInterviewAnalysis(client, otherMeeting, { pipeline }), null);

    // Both Interviews tab and Calls tab see the interview analysis.
    const list = await listInterviews(client, ORG, farah.candidateId, "https://app.example.com");
    const online = list.find((i) => i.meetingId === dedicatedMeeting)!;
    const inPerson = list.find((i) => i.meetingId === RECORDING)!;
    assert.equal(online.analysis?.status, "done");
    assert.equal(online.analysis?.result?.overallSentiment, "positive");
    assert.equal(online.analysis?.result?.answers?.[0].verdict, "clear");
    assert.deepEqual(online.analysis?.result?.notCovered, ["TDS"]);
    assert.equal(inPerson.analysis?.status, "done");
    assert.equal(inPerson.analysis?.round, "round_2");
    assert.deepEqual((await db.query('select meeting_id from interview_analysis_consents')).rows, []);
    assert.equal((await retryCall(client, ORG, online.analysis!.id)).status, "uploaded");
    assert.equal((await ensureInterviewAnalysis(client, dedicatedMeeting, { orgId: ORG, pipeline }))?.status, "done");
    const calls = await listCalls(client, ORG, farah.candidateId);
    assert.equal(calls.length, 2);
    assert.ok(calls.every(c => !c.consentConfirmed));
    assert.ok(calls.some((c) => c.id === online.analysis?.id && c.fileName === "Video interview · L1"));
    assert.ok(calls.some((c) => c.id === inPerson.analysis?.id && c.fileName === "In-person interview · L2"));
  });
  it("waits for Done and every scorecard, then routes the report once with directors opted in separately", async () => {
    const manager = "00000000-0000-0000-0000-0000000000c1";
    const head = "00000000-0000-0000-0000-0000000000c2";
    const director = "00000000-0000-0000-0000-0000000000c3";
    const hr = "00000000-0000-0000-0000-0000000000c4";
    for (const [id,role] of [[manager,"member"],[head,"member"],[director,"director"],[hr,"hr"]]) {
      await db.query("insert into auth.users(id) values($1)",[id]);
      await db.query("insert into users(id,full_name,email,phone) values($1,$2,$3,'9876598111')",[id,role, id+"@example.test"]);
      await db.query("insert into organization_memberships(organization_id,user_id,role) values($1,$2,$3)",[ORG,id,role]);
    }
    await db.query("insert into employee_profiles(organization_id,user_id,first_name,last_name,employee_code) values($1,$2,'Manager','Test','MGT1')",[ORG,manager]);
    await db.query("update employee_profiles set reporting_manager_id=$1, department='Accounts' where user_id=$2",[manager,PRIYA]);
    await db.query("insert into organization_settings(organization_id,recruitment_config) values($1,$2) on conflict(organization_id) do update set recruitment_config=excluded.recruitment_config",[ORG,JSON.stringify({departmentHeads:[{department:"Accounts",userId:head}],director:{userId:director}})]);
    await db.query("update candidate_positions set jd_text='Check tax returns and Tally entries' where id=$1",[positionId]);
    const interview="00000000-0000-0000-0000-0000000000c5";
    const cards=await fileInterview(client, ORG, ME,{id:interview,candidateId:farah.candidateId,applicationId:farah.id,positionId,round:"L2",atLocal:"2026-11-21T15:00",mode:"in_person",venue:"Mumbai",interviewers:[{id:PRIYA,name:"Priya"},{id:NOMAIL,name:"Kunal"}],joinPath:null});
    assert.equal(cards.size,2);
    const {deps,log}=fakes();
    const notices:string[]=[];
    const run=()=>deliverInterviewReports(client,()=>({...deps,scorecardLink:async()=>null,notifyInApp:async ids=>{notices.push(...ids);}}),Date.now()+30000);
    const visible=async (user:string) => (await db.query("select card_id from recruitment_hiring_interviews($1,$2,false) where interview_id=$3",[ORG,user,interview])).rows.length;
    await db.query("update recruitment_scorecards set overall=4,recommendation='proceed',comments='Clear and structured',submitted_at=now() where id=$1",[cards.get(PRIYA)]);
    await run();
    assert.equal(notices.length,0);
    await db.query("update recruitment_interviews set status='done' where id=$1",[interview]);
    await run();
    assert.equal(notices.length,0);
    assert.equal(await visible(manager),0);
    await db.query("update recruitment_scorecards set overall=5,recommendation='hold',comments='Good examples',submitted_at=now() where id=$1",[cards.get(NOMAIL)]);
    await run();
    assert.equal(await visible(manager),2);
    assert.equal(await visible(head),2);
    assert.deepEqual(notices.slice().sort(),[manager,head,hr].sort());
    assert.equal(log.emails.length,3);
    assert.ok(log.emails.every(e=>e.html.includes('Priya') && e.html.includes('Good examples') && e.html.includes('Check tax returns') && e.html.includes(interview)));
    assert.ok(log.whatsapp.length);
    for (const {templateParams, userName} of log.whatsapp) {
      assert.equal(templateParams.length, 7);
      assert.equal(templateParams[0], userName);
      assert.equal(templateParams[3], 'L2');
      assert.ok(templateParams[4].includes('Priya - 4/5 - Proceed'));
      assert.ok(templateParams[4].includes('Kunal - 5/5 - Hold'));
      assert.ok(templateParams[5].includes('Priya: Clear and structured'));
      assert.ok(templateParams[5].includes('Kunal: Good examples'));
      assert.equal(templateParams[6], interview);
    }
    await db.query("update organization_settings set hrms_disabled_notifications=$2 where organization_id=$1",[ORG,JSON.stringify({director_interview_report:["app","whatsapp"]})]);
    await db.query("update recruitment_interviews set report_due_at=date_trunc('milliseconds',now()) where id=$1",[interview]);
    await run();
    assert.equal(log.emails.length,4);
    assert.equal(log.emails[3].to,director+"@example.test");
    assert.equal(notices.length,3);
    await run();
    assert.equal(log.emails.length,4);
    const eventId='00000000-0000-4000-8000-0000000000c6';
    await db.query("update candidate_positions set department='Accounts' where id=$1",[positionId]);
    await db.query("insert into employee_profiles(organization_id,user_id,first_name,last_name,employee_code,reporting_manager_id,department) values($1,$2,'Head','Test','HOD1',$3,'Accounts')",[ORG,head,manager]);
    const saveRules = () => client.rpc("save_recruitment_hr_rules", {p_org:ORG,p_revision:0,p_routes:{},p_muted:{[manager]:['leadership']}});
    assert.equal((await saveRules()).data,true);
    assert.equal((await saveRules()).data,false);
    await db.query("update organization_settings set recruitment_config=recruitment_config-'hrRules' where organization_id=$1",[ORG]);
    const recipients = await leadership(client,ORG,'Accounts',[PRIYA,manager,crypto.randomUUID()]);
    assert.deepEqual(recipients.map(p=>p.id).sort(),[head,PRIYA].sort());
    assert.equal(recipients.find(p=>p.id===PRIYA)?.automatic,false);
    await fileInterview(client,ORG,ME,{id:eventId,candidateId:farah.candidateId,applicationId:farah.id,positionId,round:"L3",atLocal:"2026-11-22T15:00",mode:"in_person",venue:"Mumbai",interviewers:[{id:PRIYA,name:"Priya"}],joinPath:null,leadershipIds:[head,manager,PRIYA],leadershipOptions:{extraIds:[PRIYA],whatsapp:'Meet {{candidate}} at {{time}}',email:{subject:"New {{round}}",body:"Review <{{role}}>",buttonLabel:"Open brief"}}});
    const alerts=()=>dispatchAlerts(client,()=>({...deps,scorecardLink:async()=>null,notifyInApp:async ids=>{notices.push(...ids)}}),Date.now()+30000,eventId);
    await Promise.all([alerts(),alerts()]);
    await alerts();
    assert.deepEqual(notices.slice(3).sort(),[head,PRIYA].sort());
    const alert = log.whatsapp.at(-1);
    assert.equal(alert?.templateParams.length,9);
    assert.equal(alert?.templateParams[8],eventId);
    assert.equal(alert?.templateParams[7],'Meet Farah Naik at 3:00 pm (IST)');
    assert.equal(alert?.templateParams[0],'Head Test');
    assert.ok(!alert?.templateParams.join(' ').includes('https://'));
    for (const part of ["New L3","Review &lt;","Open brief"]) assert.ok(log.emails.at(-1)!.html.includes(part));
    assert.ok(log.emails.at(-1)?.html.includes('/interview-brief/'+eventId));
    await db.query("update recruitment_interviews set at=at+interval '1 hour',at_local='2026-11-22T16:00' where id=$1",[eventId]);
    const failEmail=async()=>{throw Error('offline')};
    await dispatchAlerts(client,()=>({...deps,sendEmail:failEmail,scorecardLink:async()=>null,notifyInApp:async ids=>{notices.push(...ids)}}),Date.now()+30000,eventId);
    const sent=log.emails.length;
    await alerts();
    assert.equal(log.emails.length,sent);
    await db.query("update event_outbox set payload=jsonb_set(payload,'{due_at}',to_jsonb(''::text)) where entity_id=$1 and status='retry'",[eventId]);
    await alerts();
    assert.equal(log.emails.length,sent+2);
    assert.match(log.emails.at(-1)!.html,/Interview rescheduled/);
    await db.query("update recruitment_interviews set status='cancelled' where id=$1",[eventId]);
    await alerts();
    assert.deepEqual(notices.slice(3).sort(),[head,head,head,PRIYA,PRIYA,PRIYA].sort());
    const history=await db.query("select meta from candidate_actions where candidate_id=$1 and meta->>'kind'='delivery' and meta->>'event' like 'Interview cancelled%'",[farah.candidateId]);
    assert.equal(history.rows.length,5);
  });

});

describe("interview analysis before migration 20261126000002", () => {
  it("lists interviews cleanly and ignores missing meeting_id without failing", async () => {
    const db = await freshDb({ callMeeting: false });
    await installScreeningWorkflow(db);
    try {
      await db.query("insert into public.organizations (id) values ($1)", [ORG]);
      await db.query("insert into auth.users (id) values ($1)", [USER]);
      await db.exec("create table public.meeting_notes (id uuid primary key, purpose text, status text, transcript jsonb, summary jsonb, duration_seconds integer, stt jsonb, meeting_date text)");
      const client = pgliteSupabase(db);
      const positionId = (await createPosition(client, ORG, ME, { title: "Accountant" })).id;
      const { record } = await createRecord(client, ORG, USER, { fullName: "Mira K", phone: "9876500005", role: "Accountant" });
      await addMembers(client, ORG, ME, positionId, [record.id]);
    await db.query("update candidate_position_members set stage='screening_pending' where organization_id=$1 and position_id=$2 and application_id=$3",[ORG,positionId,record.id]);
    await completeScreeningReview(client, ORG, ME, (await client.from("candidate_position_members").select("id").eq("organization_id", ORG).eq("position_id", positionId).eq("application_id", record.id).single()).data!.id, { note: "Screened", currentAnnualCtc: null, expectedAnnualCtc: null });
      const { deps } = fakes();
      await scheduleInterview(client, ORG, ME, {
        applicationId: record.id, positionId, round: "L1", at: "2026-11-21T11:00", mode: "online", notify: { whatsapp: false, email: false, interviewers: false },
      }, deps);
      await db.query("insert into public.meeting_notes (id, purpose, status, transcript, summary) values ($1, 'interview', 'ready', $2, $3)", [MEETING, JSON.stringify([{ speaker: null, start: 0, end: 5, text: "Talked about GST." }]), JSON.stringify({ summary: "Good.", decisions: [], openQuestions: [] })]);
      resetInterviewAnalysisChecks();
      assert.equal(await ensureInterviewAnalysis(client, MEETING, { orgId: ORG }), null);
      const list = await listInterviews(client, ORG, record.candidateId, "https://app.example.com");
      assert.equal(list[0].meeting?.status, "ready");
      assert.equal(list[0].analysis, undefined);
    } finally {
      await db.close();
    }
  });
});

describe("schedule interview before migration 20261119000002", () => {
  it("still schedules, but does not send the WhatsApp invite it could not record", async () => {
    const db = await freshDb({ interviews: false });
    await installScreeningWorkflow(db);
    try {
      await db.query("insert into public.organizations (id) values ($1)", [ORG]);
      await db.query("insert into auth.users (id) values ($1)", [USER]);
      const client = pgliteSupabase(db);
      const positionId = (await createPosition(client, ORG, ME, { title: "Accountant" })).id;
      const { record } = await createRecord(client, ORG, USER, { fullName: "Hina S", phone: "9876500004", role: "Accountant" });
      await addMembers(client, ORG, ME, positionId, [record.id]);
    await db.query("update candidate_position_members set stage='screening_pending' where organization_id=$1 and position_id=$2 and application_id=$3",[ORG,positionId,record.id]);
    await completeScreeningReview(client, ORG, ME, (await client.from("candidate_position_members").select("id").eq("organization_id", ORG).eq("position_id", positionId).eq("application_id", record.id).single()).data!.id, { note: "Screened", currentAnnualCtc: null, expectedAnnualCtc: null });
      const { deps, log } = fakes();
      const { sent } = await scheduleInterview(client, ORG, ME, {
        applicationId: record.id, positionId, round: "L1", at: "2026-11-21T11:00", mode: "online", notify: { whatsapp: true, email: false, interviewers: false },
      }, deps);
      assert.equal(log.whatsapp.length, 0);
      assert.match(sent[0].note ?? "", /20261119000002/);
    } finally {
      await db.close();
    }
  });
});
import { completeScreeningReview } from "../../backend/lib/candidates/screening-review";
