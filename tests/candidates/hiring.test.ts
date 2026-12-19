/**
 * The hiring flow after booking (owner 2026-11-21; migration 20261121000003), against the real migrations in PGlite:
 * an interview's follow-up and reminders, blind scorecards, the offer's approvals (HR Head; the Director above the
 * band; never the proposer), the letter's blanks blocking release, the answer, joining (the position closes) and
 * dropping (it reopens), the chasers, and the dashboard. No message leaves: email is a recorder.
 */
import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";

import { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";

import { resetHistoryCheck } from "../../backend/lib/candidates/actions";
import {
  createOffer, decideOffer, editLetter, fileInterview, istToInstant, letterGaps, listOffers, listScorecardInterviews, recordJoining, recordResponse, releaseOffer,
  rescheduleInterview, runInterviewJobs, runOfferJobs, scorecardContext, setInterviewStatus, shareScorecard, submitScorecard, type FlowDeps,
} from "../../backend/lib/candidates/hiring";
import { addMembers, createPosition, getPosition, listMembers } from "../../backend/lib/candidates/positions";
import { interviewsBetween, recruitmentDashboard } from "../../backend/lib/candidates/recruitment-dashboard";
import { createRecord } from "../../backend/lib/candidates/records";
import { DEFAULT_OUTREACH } from "../../backend/lib/candidates/outreach-settings";
import { loadRecruitmentConfig, saveDepartmentHeads, saveOutreachSettings, saveRecruitmentConfig } from "../../backend/lib/candidates/requisitions";
import { addWorkingDays, DAY, indiaWeekday } from "../../backend/lib/candidates/workdays";

import { freshDb,installScreeningWorkflow } from "./db-stub";
import { pgliteSupabase } from "./pglite-supabase";

const ORG = "00000000-0000-0000-0000-00000000000a";
const RECRUITER = "00000000-0000-0000-0000-000000000021";
const HR_HEAD = "00000000-0000-0000-0000-000000000022";
const DIRECTOR = "00000000-0000-0000-0000-000000000023";
const PANEL = "00000000-0000-0000-0000-000000000024";
const PANEL2 = "00000000-0000-0000-0000-000000000025";
const by = (id: string, name: string) => ({ id, name });
const ME = by(RECRUITER, "Roohi");
const NOW = new Date("2026-11-21T04:30:00Z"); // 10:00 IST

describe("the hiring flow after booking", () => {
  let db: PGlite;
  let client: SupabaseClient;
  let positionId: string;
  let farah: { id: string; candidateId: string };
  const sent: { to: string; subject: string; html: string }[] = [];
  const deps: FlowDeps = {
    async sendEmail(to, subject, html) { sent.push({ to, subject, html }); },
    async scorecardLink(_org, card) { return `https://app.test/score/${card.id}`; },
    appUrl: "https://app.test",
    now: () => NOW,
  };
  const q = async <T>(sql: string, params: unknown[] = []) => (await db.query<T>(sql, params)).rows;

  before(async () => {
    db = await freshDb();
    await installScreeningWorkflow(db);
    await db.query("insert into public.organizations (id) values ($1)", [ORG]);
    for (const [id, name, email, role] of [[RECRUITER, "Roohi", "roohi@example.com", "hr"], [HR_HEAD, "Anita Verma", "anita@example.com", "hr_head"], [DIRECTOR, "Sunil Mehta", "sunil@example.com", "director"], [PANEL, "Priya Shah", "priya@example.com", "manager"], [PANEL2, "Kunal Rao", "kunal@example.com", "manager"]] as const) {
      await db.query("insert into auth.users (id) values ($1)", [id]);
      await db.query("insert into public.users (id, full_name, email) values ($1, $2, $3)", [id, name, email]);
      await db.query("insert into public.organization_memberships (user_id, organization_id, role) values ($1, $2, $3)", [id, ORG, role]);
    }
    client = pgliteSupabase(db);
    await saveRecruitmentConfig(client, ORG, { hrHead: { userId: HR_HEAD }, director: { userId: DIRECTOR } });
    positionId = (await createPosition(client, ORG, ME, { title: "Accounts Executive", location: "Vadodara", openings: 1 })).id;
    const { record } = await createRecord(client, ORG, RECRUITER, { fullName: "Farah Naik", phone: "9876500002", email: "farah@example.com", role: "Accounts Executive" });
    farah = { id: record.id, candidateId: record.candidateId };
    await addMembers(client, ORG, ME, positionId, [farah.id]);
    await db.query("update candidate_position_members set stage='screening_pending' where organization_id=$1 and position_id=$2 and application_id=$3",[ORG,positionId,farah.id]);
    await completeScreeningReview(client, ORG, ME, (await client.from("candidate_position_members").select("id").eq("organization_id", ORG).eq("position_id", positionId).eq("application_id", farah.id).single()).data!.id, { note: "Screened", currentAnnualCtc: null, expectedAnnualCtc: null });
    // The position came from a hiring request with a budget band of 3 to 4 LPA.
    await db.query("insert into public.recruitment_requisitions (organization_id, role_title, status, budget_min_ctc, budget_max_ctc, position_id, requisition_no) values ($1, 'Accounts Executive', 'approved', 300000, 400000, $2, 'REQ-2026-0009')", [ORG, positionId]);
  });
  beforeEach(() => { sent.length = 0; resetHistoryCheck(); });
  after(async () => {
    await db.close();
  });

  const interviewId = "11111111-1111-4111-8111-111111111111";

  it("files an interview with a scorecard per interviewer, reminds 24 h and 2 h before, and asks to mark it after", async () => {
    const cards = await fileInterview(client, ORG, ME, {
      id: interviewId, candidateId: farah.candidateId, applicationId: farah.id, positionId, round: "L1", atLocal: "2026-11-22T11:00", mode: "in_person", venue: "Alkapuri office",
      interviewers: [{ id: PANEL, name: "Priya Shah" }, { id: PANEL2, name: "Kunal Rao" }], joinPath: null,
    });
    assert.equal(cards.size, 2);
    const at = istToInstant("2026-11-22T11:00").getTime();
    const run = (hoursBefore: number) => runInterviewJobs(client, ORG, { ...deps, now: () => new Date(at - hoursBefore * 3_600_000) });
    assert.equal((await run(30)).reminders, 0);
    assert.equal((await run(20)).reminders, 1);
    assert.ok(sent.some((s) => s.to === "farah@example.com" && /Interview/.test(s.subject)) && sent.some((s) => s.to === "priya@example.com"), "the candidate and the panel");
    assert.equal((await run(19)).reminders, 0, "once");
    assert.equal((await run(1.5)).reminders, 1, "the 2 h reminder");
    sent.length = 0;
    assert.equal((await run(-2)).nudges, 1);
    assert.ok(sent.some((s) => s.to === "roohi@example.com" && /Interview outcome requested/.test(s.subject)), "the person who booked it is asked to mark it");
  });

  it("logs a refused candidate WhatsApp reminder, retries once, and delivers panel updates and scorecard chasers", async () => {
    const copy = new PGlite({loadDataDir: await db.dumpDataDir()});
    const client = pgliteSupabase(copy);
    const q = async <T>(sql: string, params: unknown[] = []) => (await copy.query<T>(sql,params)).rows;
    try {
      const id = '33333333-3333-4333-8333-333333333333';
      const at = '2026-12-02T11:00';
      await fileInterview(client, ORG, ME, { id, candidateId: farah.candidateId, applicationId: farah.id, positionId,
        round: 'Panel', atLocal: at, mode: 'in_person', venue: 'Main office',
        interviewers: [{id:PANEL,name:'Priya Shah'}, {id:PANEL2,name:'Kunal Rao'}], publicToken:'a'.repeat(48), joinPath:null });
      await q("update users set phone='9876500044' where id=$1",[PANEL]);
      await q("update users set phone='9876500045' where id=$1",[PANEL2]);
      const panelNames = new Map([['919876500044','Priya Shah'], ['919876500045','Kunal Rao']]);
      const panel: {phone:string; params:string[]}[] = [], app: string[] = [];
      let attempts = 0;
      const delivery: FlowDeps = {...deps, now: () => istToInstant('2026-12-01T12:00'),
        async sendWhatsApp(o) {
          if (panelNames.has(o.phone)) { panel.push({phone:o.phone, params:o.templateParams}); return {success:true}; }
          return {success: ++attempts > 1, error:'Provider refusal'};
        }, async notifyInApp(ids) { app.push(...ids); }};
      await runInterviewJobs(client,ORG,delivery);
      await runInterviewJobs(client,ORG,delivery);
      await runInterviewJobs(client,ORG,delivery);
      assert.equal(attempts,2);
      assert.deepEqual((await q<{status:string}>("select status from recruitment_message_log where channel='whatsapp' and kind='interview_reminder' order by source_ref")).map(r=>r.status),['failed','sent']);
      await rescheduleInterview(client,ORG,ME,id,{at:'2026-12-03T11:00'},delivery);
      let uncertainAttempts = 0;
      const uncertain: FlowDeps = { ...delivery, now: () => istToInstant('2026-12-02T12:00'), async sendWhatsApp(o) {
        if (panelNames.has(o.phone)) return delivery.sendWhatsApp!(o);
        uncertainAttempts++;
        return {success:false, ambiguous:true, error:'Connection lost after sending'};
      }};
      await runInterviewJobs(client,ORG,uncertain);
      await runInterviewJobs(client,ORG,uncertain);
      assert.equal(uncertainAttempts,1);
      assert.equal((await q("select id from recruitment_message_log where status='unknown' and channel='whatsapp'")).length,1);
      await setInterviewStatus(client,ORG,ME,id,{status:'cancelled',reason:'Panel unavailable'},delivery);
      for (const [phone,name] of panelNames) {
        const messages = panel.filter(message => message.phone === phone).map(message => message.params);
        assert.deepEqual(messages.map(params => params[1]), ['Reminder','Rescheduled','Reminder','Cancelled']);
        for (const params of messages) {
          assert.equal(params.length,6);
          assert.equal(params[0],name);
          assert.deepEqual(params.slice(2,4),['Farah Naik','Accounts Executive']);
          assert.match(params[4],/IST/);
          assert.ok(params[5]);
        }
        assert.equal(messages.at(-1)?.[5],'Panel unavailable');
      }
      await q("update recruitment_interviews set status='done' where id=$1",[id]);
      await runInterviewJobs(client,ORG,delivery,istToInstant('2026-12-04T12:00'));
      assert.ok(app.includes(PANEL));
      assert.ok(sent.some(m => m.to==='priya@example.com' && /scorecard/i.test(m.subject)));
    } finally { await copy.close(); }
  });

  it("moves an interview (everyone told, reminders again) and marks it done", async () => {
    await assert.rejects(rescheduleInterview(client, ORG, ME, interviewId, { at: "2020-01-01T10:00" }, deps), /past/);
    await assert.rejects(rescheduleInterview(client, ORG, ME, interviewId, { at: "2026-11-21T10:00" }, deps), /past/);
    const moved = await rescheduleInterview(client, ORG, ME, interviewId, { at: "2026-11-23T15:00", reason: "Panel travelling" }, deps);
    assert.equal(moved.told, 3, "the candidate and two interviewers");
    const [row] = await q<{ at_local: string; reminded_24_at: string | null }>("select at_local, reminded_24_at from public.recruitment_interviews where id = $1", [interviewId]);
    assert.deepEqual(row, { at_local: "2026-11-23T15:00", reminded_24_at: null });
    // Owner 2026-12-08: an interview can move into its own current hour (15:00–16:00 → 15:30–16:30).
    await rescheduleInterview(client, ORG, ME, interviewId, { at: "2026-11-23T15:30", notify: false }, deps);
    assert.equal((await q<{ at_local: string }>("select at_local from public.recruitment_interviews where id = $1", [interviewId]))[0].at_local, "2026-11-23T15:30");
    // Owner 2026-12-09: a clash never blocks a reschedule; it is saved with a warning.
    const other = "22222222-2222-4222-8222-222222222229";
    await fileInterview(client, ORG, ME, { id: other, candidateId: farah.candidateId, applicationId: farah.id, positionId, round: "Extra", atLocal: "2026-11-23T17:00",
      mode: "in_person", venue: null, interviewers: [{ id: PANEL, name: "Priya Shah" }], joinPath: null });
    const clash = await rescheduleInterview(client, ORG, ME, interviewId, { at: "2026-11-23T17:30", notify: false }, deps);
    assert.match(clash.warning ?? "", /moved anyway/);
    assert.equal((await q<{ at_local: string }>("select at_local from public.recruitment_interviews where id = $1", [interviewId]))[0].at_local, "2026-11-23T17:30");
    assert.equal((await rescheduleInterview(client, ORG, ME, interviewId, { at: "2026-11-23T15:30", notify: false }, deps)).warning, undefined);
    await q("delete from public.recruitment_scorecards where interview_id = $1", [other]);
    await q("delete from public.recruitment_interviews where id = $1", [other]);
    sent.length = 0;
    assert.deepEqual(await setInterviewStatus(client, ORG, ME, interviewId, { status: "done" }, deps), { status: "done", told: 2 });
    assert.deepEqual(sent.map(mail => mail.to).sort(), ['kunal@example.com', 'priya@example.com']);
    assert.ok(sent.every(mail => /Open your scorecard/.test(mail.html)));
    assert.deepEqual(await setInterviewStatus(client, ORG, ME, interviewId, { status: "done" }, deps), { status: "done", told: 0 });
    assert.equal(sent.length, 2);
    await assert.rejects(setInterviewStatus(client, ORG, ME, interviewId, { status: "cancelled" }, deps), /already closed/);
  });

  it("takes each scorecard once, needs a comment to reject, and shows the others only after submitting", async () => {
    const [mine, theirs] = await q<{ id: string }>("select id from public.recruitment_scorecards where interview_id = $1 order by panel_name desc", [interviewId]);
    const ratings = { "Technical skill": 4, Communication: 4, Attitude: 5, "Relevant experience": 3 };
    await assert.rejects(submitScorecard(client, mine.id, { ratings, overall: 2, recommendation: "reject" }), /Comments are required to reject/);
    await assert.rejects(submitScorecard(client, mine.id, { ratings: { Attitude: 5 }, overall: 4, recommendation: "proceed" }), /Rate Technical skill/);
    const beforeShare = sent.length;
    assert.deepEqual(await shareScorecard(client, ORG, mine.id, "copy", deps), { url: `https://app.test/score/${mine.id}` });
    assert.equal(sent.length, beforeShare);
    await assert.rejects(shareScorecard(client, PANEL, mine.id, "email", deps), /no longer there/);
    assert.deepEqual(await shareScorecard(client, ORG, mine.id, "email", deps), { email: "priya@example.com" });
    assert.equal(sent.length, beforeShare + 1);
    assert.equal(sent.at(-1)?.to, "priya@example.com");
    assert.ok(sent.at(-1)?.html.includes(`https://app.test/score/${mine.id}`));
    await assert.rejects(shareScorecard(client, ORG, mine.id, "email", { ...deps, scorecardLink: async () => null }), /create the scorecard link/);
    assert.equal(sent.length, beforeShare + 1);
    await db.exec("begin");
    try {
      // A missing optional column would abort this transaction before the offer read could fall back.
      await db.exec("alter table recruitment_offers add column candidate_approval_id uuid, add column onboarding_removed_at timestamptz");
      const offer = await createOffer(client, ORG, ME, { applicationId: farah.id, positionId, proposedCtc: 400000 }, deps);
      assert.equal(offer.status, "pending", "a completed interview can proceed to approval without any panel feedback");
    } finally { await db.exec("rollback"); }
    const first = await submitScorecard(client, mine.id, { ratings, overall: 4, recommendation: "proceed", comments: "Strong on Tally." });
    assert.equal(first.others.length, 0, "nobody else has submitted: nothing to see");
    const overview = await listScorecardInterviews(client, ORG, farah.candidateId);
    assert.equal(overview[0]?.positionTitle, "Accounts Executive");
    assert.deepEqual(overview[0]?.scorecards.map(card => [card.overall, card.comments]), [[4, "Strong on Tally."]]);
    assert.deepEqual(await listScorecardInterviews(client, PANEL, farah.candidateId), []);
    await assert.rejects(submitScorecard(client, mine.id, { ratings, overall: 4, recommendation: "proceed" }), /already submitted/);
    await assert.rejects(shareScorecard(client, ORG, mine.id, "email", deps), /already submitted/);
    const second = await submitScorecard(client, theirs.id, { ratings, overall: 3, recommendation: "hold", comments: "Check references." });
    assert.deepEqual(second.others.map((c) => [c.overall, c.recommendation]), [[4, "proceed"]], "after submitting, the other card is visible");
    const dashboard = await recruitmentDashboard(client, ORG, new Date("2026-11-24T00:00:00Z"), true);
    assert.ok(dashboard.spotlight?.some(p => p.record.candidateId === farah.candidateId && p.member.score?.overall === 3.5));
    // Chasers only for cards still empty: none left here.
    assert.equal((await runInterviewJobs(client, ORG, { ...deps, now: () => new Date(istToInstant("2026-11-23T15:00").getTime() + 30 * 3_600_000) })).chasers, 0);
  });

  it("loads an unused scorecard only for its assigned interviewer with the candidate and role", async () => {
    const fresh = await fileInterview(client, ORG, ME, {
      id: "22222222-2222-4222-8222-222222222223", candidateId: farah.candidateId, applicationId: farah.id, positionId,
      round: "Technical", atLocal: "2026-11-25T11:00", mode: "in_person", venue: null, interviewers: [{ id: PANEL, name: "Priya Shah" }], joinPath: null,
    });
    const token = { entityId: fresh.get(PANEL)!, organizationId: ORG, userId: PANEL };
    await q("update public.candidate_positions set jd_text = 'Review monthly accounts' where id = $1", [positionId]);
    await q(`insert into public.candidate_resume_files (organization_id, candidate_id, sha256, file_name, file_type, file_size, storage_path, status, resume_text)
      values ($1, $2, repeat('a', 64), 'Farah.pdf', 'application/pdf', 10, 'farah.pdf', 'ready', 'Reconciled monthly accounts'),
      ($1, null, repeat('b', 64), 'Unrelated.pdf', 'application/pdf', 10, 'unrelated.pdf', 'ready', 'Private unrelated resume')`, [ORG, farah.candidateId]);
    const context = await scorecardContext(client, token);
    assert.equal(context?.candidate, "Farah Naik");
    assert.equal(context?.role, "Accounts Executive");
    assert.equal(context && "jd" in context, false);
    assert.equal(context && "resume" in context, false);
    assert.equal(await scorecardContext(client, { ...token, userId: PANEL2 }), null);
    assert.equal(await scorecardContext(client, { ...token, organizationId: PANEL2 }), null);
    await db.exec("begin");
    try {
      await db.exec("alter table public.candidates add column if not exists consent_status text");
      await q("update public.candidates set do_not_contact_at = now() where id = $1", [farah.candidateId]);
      assert.equal(await scorecardContext(client, token), null);
    } finally { await db.exec("rollback"); }
    await q("update public.recruitment_interviews set status = 'cancelled' where id = $1", ["22222222-2222-4222-8222-222222222223"]);
    assert.equal(await scorecardContext(client, token), null);
  });

  it("tells HR by email and WhatsApp for each Director decision, including the reason",async () => {
    for (const decision of ['approve','revise','reject'] as const) {
      const copy = new PGlite({loadDataDir: await db.dumpDataDir()});
      const client = pgliteSupabase(copy);
      const q = (sql: string, params: unknown[]) => copy.query(sql,params);
      try {
        await q("update users set phone=case when id=$1 then '9876500042' else '9876500043' end where id in ($1,$2)",[HR_HEAD,RECRUITER]);
        if (decision === 'reject') await q("update users set full_name=' ' where id=$1",[RECRUITER]);
        const messages: {phone:string; campaignName:string; templateParams:string[]}[] = [];
        const channels: FlowDeps = {...deps, sendWhatsApp: async o => { messages.push(o); return {success:true}; }};
        const offer = await createOffer(client,ORG,ME,{applicationId:farah.id,positionId,proposedCtc:460000},channels);
        await decideOffer(client,ORG,by(HR_HEAD,'HR Head'),offer.id,{decision:'approve'},channels);
        sent.length=0;
        await decideOffer(client,ORG,by(DIRECTOR,'Director'),offer.id,{decision,reason:decision==='approve' ? undefined : 'Check the allowance'},channels);
        const notices=sent.filter(m=>m.subject==='Director decision on recruitment offer');
        assert.deepEqual(notices.map(m=>m.to).sort(),['anita@example.com','roohi@example.com']);
        assert.deepEqual(messages.map(m=>[m.phone,m.templateParams[0]]).sort(),[
          ['919876500042','Anita Verma'], ['919876500043',decision==='reject'?'there':'Roohi'],
        ]);
        for (const message of messages) {
          assert.equal(message.campaignName,process.env.AISENSY_DIRECTOR_OFFER_DECISION_CAMPAIGN || 'hr_director_offer_decision_v2');
          assert.equal(message.templateParams.length,2);
        }
        for (const content of [...messages.map(m=>m.templateParams[1]),...notices.map(m=>m.html)]) {
          assert.match(content,/Farah Naik/);
          assert.match(content, decision==='approve' ? /approved/ : /Check the allowance/);
        }
      } finally { await copy.close(); }
    }
  });

  it("routes an offer above the band to the HR Head then the Director; never the proposer; the letter's blanks block release", async () => {
    await assert.rejects(createOffer(client, ORG, ME, { applicationId: farah.id, positionId, proposedCtc: 0 }, deps), /CTC/);
    const offer = await createOffer(client, ORG, ME, { applicationId: farah.id, positionId, proposedCtc: 450_000, joiningDate: "2026-12-15", note: "Best of three." }, deps);
    assert.deepEqual([offer.status, offer.currentLevel, offer.needsDirector, offer.variancePct, offer.requisitionNo], ["pending", "hr_head", true, 12.5, "REQ-2026-0009"]);
    assert.ok(sent.some((s) => s.to === "anita@example.com" && /Offer to approve/.test(s.subject)));
    await assert.rejects(createOffer(client, ORG, ME, { applicationId: farah.id, positionId, proposedCtc: 400_000 }, deps), /already has an open offer/);
    await assert.rejects(decideOffer(client, ORG, by(DIRECTOR, "Sunil Mehta"), offer.id, { decision: "approve" }, deps), /Only the HR Head/);
    await assert.rejects(releaseOffer(client, ORG, ME, offer.id, deps), /cannot be released until every approval is in/);

    // Nobody recruits for the position yet, so the letter's {{recruiter_name}} stays blank.
    await db.query("update public.candidate_positions set recruiter_id = null where id = $1", [positionId]);
    const toDirector = await decideOffer(client, ORG, by(HR_HEAD, "Anita Verma"), offer.id, { decision: "approve" }, deps);
    assert.deepEqual([toDirector.status, toDirector.currentLevel], ["pending", "director"]);
    await q("update organization_memberships set role='org_super_admin' where organization_id=$1 and user_id in ($2,$3)", [ORG,DIRECTOR,PANEL2]);
    await assert.rejects(decideOffer(client, ORG, by(PANEL2, "Unassigned director"), offer.id, {decision:"approve"}, deps), {status:403});
    const approved = await decideOffer(client, ORG, by(DIRECTOR, "Sunil Mehta"), offer.id, { decision: "approve" }, deps);
    assert.equal(approved.status, "approved");
    assert.match(approved.letter ?? "", /Dear Farah Naik,[\s\S]*Accounts Executive[\s\S]*Vadodara[\s\S]*₹4.5 LPA[\s\S]*2026-12-15/);
    assert.deepEqual(approved.letterGaps, ["{{recruiter_name}}"], "the app does not know the recruiter's name here");
    const [decision] = await q<{ created_at: string }>("select created_at from public.recruitment_offer_events where offer_id = $1 and action = 'approved' order by created_at desc limit 1", [offer.id]);
    const approvedAt = new Date(decision.created_at);
    const releaseDue = addWorkingDays(approvedAt, indiaWeekday(approvedAt) === 0 ? 2 : 1);
    assert.equal(await runOfferJobs(client, ORG, deps, new Date(+approvedAt + DAY / 2)), 0);
    assert.equal(await runOfferJobs(client, ORG, deps, releaseDue), 1);
    assert.ok(sent.some(s => s.to === "roohi@example.com" && /Approved LOI waiting/.test(s.subject)));
    assert.equal(await runOfferJobs(client, ORG, deps, releaseDue), 0);
    await assert.rejects(releaseOffer(client, ORG, ME, offer.id, deps), /Fill the blanks/);
    const fixed = await editLetter(client, ORG, ME, offer.id, { letter: (approved.letter ?? "").replace("{{recruiter_name}}", "Roohi") });
    assert.deepEqual(letterGaps(fixed.letter), []);
    sent.length = 0;
    const released = await releaseOffer(client, ORG, ME, offer.id, deps);
    assert.equal(released.status, "released");
    assert.ok(sent.some((s) => s.to === "farah@example.com" && /Letter of intent/.test(s.subject)), "the letter goes to the candidate");
  });

  it("chases an unanswered offer, records the answer, and closes the position when the person joins", async () => {
    const [offer] = await listOffers(client, ORG, { userId: RECRUITER }, { candidateId: farah.candidateId });
    sent.length = 0;
    await runOfferJobs(client, ORG, deps, addWorkingDays(new Date(offer.releasedAt!), 2));
    assert.ok(sent.some((s) => s.to === "farah@example.com" && /Your offer/.test(s.subject)));
    await assert.rejects(recordResponse(client, ORG, ME, offer.id, { response: "declined" }), /reason/);
    const accepted = await recordResponse(client, ORG, ME, offer.id, { response: "accepted" });
    assert.deepEqual([accepted.status, accepted.joiningDate], ["accepted", "2026-12-15"]);
    const dashboard = await recruitmentDashboard(client, ORG, NOW, true);
    assert.ok(dashboard.offersInPlay?.some(o => o.id === offer.id && o.joiningDate === "2026-12-15"));
    assert.ok(!dashboard.today.offersAwaiting.some(o => o.id === offer.id));
    const joined = await recordJoining(client, ORG, ME, offer.id, { outcome: "joined" }, deps);
    assert.equal(joined.status, "joined");
    assert.equal((await getPosition(client, ORG, positionId)).status, "closed", "its one opening is filled");
  });

  it("reopens the position and alerts the HR Head and Director when an accepted offer drops", async () => {
    await db.query("update public.recruitment_requisitions set positions=2 where position_id=$1", [positionId]);
    await db.query("update public.candidate_positions set status = 'open', openings=2, closed_at = null where id = $1", [positionId]);
    const { record } = await createRecord(client, ORG, RECRUITER, { fullName: "Imran Shaikh", phone: "9876500003", email: "imran@example.com", role: "Accounts Executive" });
    await addMembers(client, ORG, ME, positionId, [record.id]);
    await db.query("update candidate_position_members set stage='screening_pending' where organization_id=$1 and position_id=$2 and application_id=$3",[ORG,positionId,record.id]);
    await completeScreeningReview(client, ORG, ME, (await client.from("candidate_position_members").select("id").eq("organization_id", ORG).eq("position_id", positionId).eq("application_id", record.id).single()).data!.id, { note: "Screened", currentAnnualCtc: null, expectedAnnualCtc: null });
    // Within-band offers use the HR Head only by default.
    await saveOutreachSettings(client, ORG, DEFAULT_OUTREACH);
    await saveDepartmentHeads(client, ORG, { heads: [{ department: "Finance", userId: PANEL2 }] });
    await db.query("update recruitment_requisitions set department='Finance', raised_by=$1 where position_id=$2", [PANEL, positionId]);
    const proposal = { applicationId: record.id, positionId, proposedCtc: 350_000 };
    await assert.rejects(createOffer(client, ORG, ME, proposal, deps), /Complete an interview/);
    const id = "22222222-2222-4222-8222-222222222222";
    await fileInterview(client, ORG, ME, { id, candidateId: record.candidateId, applicationId: record.id, positionId, round: "HR", atLocal: "2026-11-22T11:00", mode: "in_person", venue: null, joinPath: null, interviewers: [] });
    await assert.rejects(createOffer(client, ORG, ME, proposal, deps), /scheduled interviews/);
    await setInterviewStatus(client, ORG, ME, id, { status: "done" }, deps);
    const offer = await createOffer(client, ORG, ME, { applicationId: record.id, positionId, proposedCtc: 350_000, joiningDate: "2026-12-20" }, deps);
    assert.equal(offer.needsDirector, false, "within the band: the HR Head only");
    assert.equal(offer.currentLevel, "hr_head");
    assert.equal((await decideOffer(client, ORG, by(HR_HEAD, "Anita Verma"), offer.id, { decision: "approve" }, deps)).status, "approved");
    await editLetter(client, ORG, ME, offer.id, { letter: "Dear Imran, welcome aboard as Accounts Executive. Roohi" });
    await releaseOffer(client, ORG, ME, offer.id, deps);
    await recordResponse(client, ORG, ME, offer.id, { response: "accepted" });
    await db.query("update public.candidate_positions set status = 'closed' where id = $1", [positionId]);
    sent.length = 0;
    await assert.rejects(recordJoining(client, ORG, ME, offer.id, { outcome: "dropped" }, deps), /reason/);
    const dropped = await recordJoining(client, ORG, ME, offer.id, { outcome: "dropped", reason: "Took a counter-offer" }, deps);
    assert.equal(dropped.status, "dropped");
    assert.equal((await getPosition(client, ORG, positionId)).status, "open");
    assert.ok(["anita@example.com", "sunil@example.com"].every((to) => sent.some((s) => s.to === to && /Dropped before joining/.test(s.subject))));
  });

  it("counts the dashboard from the records", async () => {
    const d = await recruitmentDashboard(client, ORG, new Date("2026-11-24T00:00:00Z"), true);
    const role = d.roles.find((r) => r.id === positionId);
    assert.ok(role, "the open role is listed");
    assert.equal(d.funnel.reduce((n, f) => n + f.count + f.rejected, 0), 2, "both people are counted once");
    assert.ok(Array.isArray(d.today.interviews) && Array.isArray(d.today.offersAwaiting));
    assert.equal(d.interviewWeek.length, 7);
    assert.equal(d.interviewWeek.find(day => day.date === "2026-11-23")?.count, 1);
    assert.equal(d.activeCandidates, new Set(d.spotlight?.map(p => p.record.candidateId)).size);

    // Owner 2026-11-25 (workspace Pipeline and Insights tabs): the role's people by column, and where they came from.
    assert.equal(role.byColumn.length, d.funnel.length, "one count per board column");
    assert.equal(role.byColumn.reduce((n, c) => n + c, 0), role.inPipeline, "the columns add up to the people in the running");
    assert.equal(role.byColumn.reduce((n, c) => n + c, 0) + role.rejectedByColumn.reduce((n, c) => n + c, 0), 2, "and with the rejected, everyone");
    assert.equal(d.sources.reduce((n, s) => n + s.count, 0), 2, "each person's source is counted once");
  });

  it("rates each person in the pipeline from the submitted scorecards, and lists the week's interviews", async () => {
    // Owner 2026-11-25: Farah's L1 scorecards were 4 and 3.
    const farahRow = (await listMembers(client, ORG, positionId)).find((m) => m.candidateId === farah.candidateId);
    assert.deepEqual(farahRow?.score, { overall: 3.5, scorecards: 2, rounds: [{ round: "L1", overall: 3.5, scorecards: 2 }] });
    const day = await interviewsBetween(client, ORG, new Date("2026-11-23T00:00:00Z"), new Date("2026-11-24T00:00:00Z"));
    const iv = day.find((x) => x.id === interviewId);
    assert.ok(iv, "the moved interview is on the 23rd");
    assert.equal(iv.status, "done");
    assert.deepEqual([...iv.panel].sort(), ["Kunal Rao", "Priya Shah"]);
    assert.equal((await interviewsBetween(client, ORG, new Date("2026-11-21T00:00:00Z"), new Date("2026-11-22T00:00:00Z"))).some((x) => x.id === interviewId), false, "not on its old day");
    await assert.rejects(interviewsBetween(client, ORG, new Date("2026-01-01"), new Date("2026-03-01")), /42 days/);
  });

  it('sends and resends the personal scorecard by WhatsApp only to pending interviewers', async () => {
    const id = '22222222-2222-4222-8222-222222222225';
    const cards = await fileInterview(client, ORG, ME, {
      id, candidateId: farah.candidateId, applicationId: farah.id, positionId, round: 'L1', atLocal: '2026-11-23T16:00', mode: 'in_person', venue: null,
      interviewers: [{ id: PANEL, name: 'Priya Shah' }, { id: PANEL2, name: 'Kunal Rao' }], joinPath: null,
    });
    await db.query('update recruitment_scorecards set submitted_at=now() where id=$1', [cards.get(PANEL2)]);
    await db.query('update users set phone=$1 where id=$2', ['9876500024', PANEL]);
    // Owner 2026-12-09 (migration 20261209000001): the invite link does not count as a sent scorecard; Done with no channel sends none.
    await db.query('alter table recruitment_scorecards add column if not exists requested_at timestamptz');
    const requestedAt = async (card: string | undefined) => (await q<{ requested_at: Date | null }>('select requested_at from recruitment_scorecards where id=$1', [card]))[0].requested_at;
    assert.equal(await requestedAt(cards.get(PANEL)), null);
    const quiet = '22222222-2222-4222-8222-222222222226';
    const quietCards = await fileInterview(client, ORG, ME, {
      id: quiet, candidateId: farah.candidateId, applicationId: farah.id, positionId, round: 'L2', atLocal: '2026-11-24T16:00', mode: 'in_person', venue: null,
      interviewers: [{ id: PANEL, name: 'Priya Shah' }], joinPath: null,
    });
    assert.deepEqual(await setInterviewStatus(client, ORG, ME, quiet, { status: 'done', scorecardChannels: [] }, deps), { status: 'done', told: 0 });
    assert.equal(await requestedAt(quietCards.get(PANEL)), null);
    await shareScorecard(client, ORG, quietCards.get(PANEL), 'copy', deps);
    assert.equal(await requestedAt(quietCards.get(PANEL)), null);
    // An unsent scorecard is never chased or escalated, however late it is.
    await runInterviewJobs(client, ORG, { ...deps, now: () => new Date(istToInstant('2026-11-24T16:00').getTime() + 10 * 24 * 3_600_000) });
    assert.deepEqual((await q<{ chased_24_at: Date | null; chased_48_at: Date | null; escalated_at: Date | null }>('select chased_24_at, chased_48_at, escalated_at from recruitment_scorecards where id=$1', [quietCards.get(PANEL)]))[0],
      { chased_24_at: null, chased_48_at: null, escalated_at: null });
    await db.query('update recruitment_scorecards set requested_at=now() where id=$1', [quietCards.get(PANEL)]);
    const sentBeforeChase = sent.length;
    await runInterviewJobs(client, ORG, { ...deps, now: () => new Date(istToInstant('2026-11-24T16:00').getTime() + 10 * 24 * 3_600_000) });
    const chased = (await q<{ chased_24_at: Date | null; chased_48_at: Date | null; escalated_at: Date | null }>('select chased_24_at, chased_48_at, escalated_at from recruitment_scorecards where id=$1', [quietCards.get(PANEL)]))[0];
    assert.ok(chased.chased_24_at || chased.chased_48_at || chased.escalated_at, 'a sent scorecard is chased');
    sent.length = sentBeforeChase;
    await db.query('update recruitment_scorecards set requested_at=null, chased_24_at=null, chased_48_at=null, escalated_at=null where id=$1', [quietCards.get(PANEL)]);
    const messages: string[][] = [];
    const whatsapp: FlowDeps = { ...deps, async sendWhatsApp({ phone, campaignName, templateParams }) {
      messages.push([phone, campaignName, ...templateParams]);
      return { success: true };
    } };
    const templateId = 'wa_interview_scorecard';
    await saveOutreachSettings(client, ORG, {
      ...DEFAULT_OUTREACH,
      templates: DEFAULT_OUTREACH.templates.filter(template => template.id !== templateId),
    });
    const { outreach } = await loadRecruitmentConfig(client, ORG);
    assert.ok(outreach.templates.some(template => template.id === templateId));
    assert.equal(outreach.interview.scorecardTemplateId, '');

    const status = { status: 'done', scorecardChannel: 'whatsapp' };
    await assert.rejects(setInterviewStatus(client, ORG, ME, id, status, whatsapp), /scorecard WhatsApp template/);
    await saveOutreachSettings(client, ORG, {
      ...outreach,
      interview: { ...outreach.interview, scorecardTemplateId: templateId },
    });
    await assert.rejects(shareScorecard(client, ORG, cards.get(PANEL), 'whatsapp', whatsapp), /Mark the interview Done/);
    assert.deepEqual(await setInterviewStatus(client, ORG, ME, id, { status:'done', scorecardChannels:['email','whatsapp'] }, whatsapp), { status: 'done', told: 2 });
    const sentScorecard = ['919876500024', 'hr_interview_scorecard_v1', 'Priya', 'L1', 'Accounts Executive', `https://app.test/score/${cards.get(PANEL)}`];
    assert.deepEqual(messages, [sentScorecard]);
    assert.ok(await requestedAt(cards.get(PANEL)));
    await assert.rejects(shareScorecard(client, PANEL, cards.get(PANEL), 'whatsapp', whatsapp), /no longer there/);
    await assert.rejects(shareScorecard(client, ORG, cards.get(PANEL2), 'whatsapp', whatsapp), /already submitted/);
    assert.deepEqual(await shareScorecard(client, ORG, cards.get(PANEL), 'whatsapp', whatsapp), { sentByWhatsApp: true });
    assert.deepEqual(messages, [sentScorecard, sentScorecard]);
    await db.query('update users set phone=null where id=$1', [PANEL]);
    await assert.rejects(shareScorecard(client, ORG, cards.get(PANEL), 'whatsapp', whatsapp), /no valid mobile number/);
    assert.equal(messages.length, 2);
    assert.deepEqual(sent.map(message=>message.to),['priya@example.com']);
  });
});
import { completeScreeningReview } from "../../backend/lib/candidates/screening-review";
