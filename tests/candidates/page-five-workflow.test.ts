import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { addMembers, createPosition, listMembers, moveMember, updatePosition } from "../../backend/lib/candidates/positions";
import { createRecord } from "../../backend/lib/candidates/records";
import { createOffer, type FlowDeps } from "../../backend/lib/candidates/hiring";
import { recordHiringManagerDecision, hiringManagerView } from "../../backend/lib/candidates/hiring-manager";
import { overdueInterviewRounds } from "../../backend/lib/candidates/interview-plan";
import { requireInterviewSlot, suggestInterviewSlots } from "../../backend/lib/candidates/interview-availability";
import { completeScreeningReview } from "../../backend/lib/candidates/screening-review";
import { saveRecruitmentConfig } from "../../backend/lib/candidates/requisitions";
import { runRecruitmentFollowups } from "../../backend/lib/candidates/recruitment-followups";
import { freshDb } from "./db-stub";
import { pgliteSupabase } from "./pglite-supabase";

const org = "11111111-1111-4111-8111-111111111111";
const manager = "22222222-2222-4222-8222-222222222222";
const head = "33333333-3333-4333-8333-333333333333";
const director = "44444444-4444-4444-8444-444444444444";
const actor = { id: manager, name: "Manager" };
const now = new Date("2026-11-25T09:00:00+05:30");
const migration = readFileSync("supabase/migrations/20261129000004_recruitment_interview_selection.sql", "utf8");

it("enforces the round plan, panel feedback and manager selection, supports Hold, and automatically starts offer approval", async () => {
  const db = await freshDb();
  try {
    await db.exec("create role service_role");
    await db.exec(readFileSync("supabase/migrations/20261128000004_recruitment_followups.sql", "utf8"));
    await db.exec(migration);
    await db.exec(migration);
    await db.query("insert into organizations(id) values ($1)", [org]);
    for (const [id, role] of [[manager, "manager"], [head, "hr_head"], [director, "director"]]) {
      await db.query("insert into auth.users(id) values ($1)", [id]);
      await db.query("insert into users(id,full_name,email) values ($1,$2,$3)", [id, role, `${role}@example.test`]);
      await db.query("insert into organization_memberships(organization_id,user_id,role) values ($1,$2,$3)", [org,id,role]);
    }
    const client = pgliteSupabase(db);
    await saveRecruitmentConfig(client, org, { hrHead: { userId: head }, director: { userId: director } });
    const position = await createPosition(client, org, actor, { title: "Engineer", interviewRounds: ["Manager", "HR"] });
    assert.deepEqual(position.interviewRounds, ["Manager", "HR"]);
    await assert.rejects(updatePosition(client, org, position.id, { interviewRounds: ["HR", "hr"] }), { status: 400 });
    await db.query("insert into recruitment_requisitions(organization_id,position_id,role_title,raised_by,status,budget_max_ctc) values ($1,$2,'Engineer',$3,'approved',600000)", [org,position.id,manager]);
    const { record } = await createRecord(client, org, manager, { fullName: "Candidate" });
    await addMembers(client, org, actor, position.id, [record.id]);
    const [member] = await listMembers(client, org, position.id);
    await completeScreeningReview(client, org, actor, member.id, { note: "Screened", currentAnnualCtc: 500000, expectedAnnualCtc: 650000 });
    await moveMember(client, org, actor, position.id, member.id, "final_select", null);
    const subjects: string[] = [];
    const deps: FlowDeps = { appUrl: "https://app.test", now: () => now, async sendEmail(_to, subject) { subjects.push(subject); }, async scorecardLink() { return null; } };
    const offer = { applicationId: record.id, positionId: position.id, proposedCtc: 650000 };
    const review = { positionId: position.id, memberId: member.id, expectedStage: "final_select", decision: "select", note: "Strong candidate", proposedCtc: 650000 };
    await assert.rejects(createOffer(client, org, { id: head, name: "HR" }, offer, deps), /every round/);
    const ivs: string[] = [];
    for (const round of ["Manager", "HR"]) {
      const [iv] = (await db.query<{ id: string }>("insert into recruitment_interviews(id,organization_id,position_id,candidate_id,round,status,at,at_local,interviewer_ids,status_at) values (gen_random_uuid(),$1,$2,$3,$4,'done','2026-11-23T05:30:00Z','2026-11-23T11:00',array[$5]::uuid[],'2026-11-23T06:30:00Z') returning id", [org,position.id,record.candidateId,round,manager])).rows;
      ivs.push(iv.id);
      if (round === "Manager") {
        await runRecruitmentFollowups(client, org, deps, new Date("2026-11-27T09:00:00+05:30"));
        assert.ok(subjects.some(s => s === "Interview round scheduling overdue: Engineer · HR"));
      }
    }
    await assert.rejects(recordHiringManagerDecision(client, org, actor, review, deps), /panel scorecards/);
    for (const id of ivs) await db.query("insert into recruitment_scorecards(organization_id,interview_id,panel_user_id,overall,recommendation,submitted_at) values ($1,$2,$3,4,'proceed',now())", [org,id,manager]);
    await assert.rejects(createOffer(client, org, { id: head, name: "HR" }, offer, deps), /hiring manager/);
    await assert.rejects(recordHiringManagerDecision(client, org, { id: head, name: "Other" }, review, deps), { status: 404 });
    await recordHiringManagerDecision(client, org, actor, { ...review, decision: "hold", proposedCtc: undefined, note: "Discuss joining date" }, deps);
    assert.equal((await listMembers(client, org, position.id))[0].stage, "on_hold");
    const [view] = await hiringManagerView(client, org, manager);
    assert.equal(view.candidates[0].canDecide, true);
    assert.equal(view.candidates[0].reviewStage, "final_select");
    await assert.rejects(recordHiringManagerDecision(client, org, actor, { ...review, expectedStage: "on_hold", proposedCtc: undefined }, deps), /annual CTC/);
    await recordHiringManagerDecision(client, org, actor, { ...review, expectedStage: "on_hold" }, deps);
    assert.equal((await listMembers(client, org, position.id))[0].stage, "salary_pending");
    const offers = (await db.query<{ status: string; needs_director: boolean; current_approver_id: string }>("select status,needs_director,current_approver_id from recruitment_offers")).rows;
    assert.equal(offers.length, 1);
    assert.equal(offers[0].status, "pending");
    assert.equal(offers[0].current_approver_id, head);
    assert.equal(offers[0].needs_director, true);
    await assert.rejects(recordHiringManagerDecision(client, org, actor, review, deps), /stage changed/);
    assert.equal((await db.query("select id from recruitment_offers")).rows.length, 1);
    await assert.rejects(createOffer(client, org, actor, { ...offer, proposedCtc: 700000 }, deps), /CTC proposed/);
    await updatePosition(client, org, position.id, { interviewRounds: ["Manager", "HR", "Director"] });
    subjects.length = 0;
    await runRecruitmentFollowups(client, org, deps, new Date("2026-11-30T09:00:00+05:30"));
    assert.equal(subjects.some(s => s.startsWith("Interview round scheduling overdue")), false, "an existing offer stops interview scheduling chasers");
  } finally { await db.close(); }
});

it("suggests free working-day slots and blocks candidate, panel and application-meeting conflicts", async () => {
  const db = await freshDb();
  try {
    await db.query("insert into organizations(id) values ($1)", [org]);
    await db.query("insert into auth.users(id) values ($1)", [manager]);
    const client = pgliteSupabase(db);
    const position = await createPosition(client, org, actor, { title: "Engineer" });
    const { record } = await createRecord(client, org, manager, { fullName: "Candidate" });
    await db.query("insert into recruitment_interviews(id,organization_id,position_id,candidate_id,round,status,at,at_local,interviewer_ids) values (gen_random_uuid(),$1,$2,$3,'Manager','scheduled',$4,'2026-11-25T09:00',array[$5]::uuid[])", [org,position.id,record.candidateId,now,manager]);
    await db.exec("create table meeting_notes(id uuid primary key,scheduled_for timestamptz,attendee_ids uuid[],created_by uuid,status text,purpose text)");
    await db.query("insert into meeting_notes values (gen_random_uuid(),'2026-11-25T04:30:00Z',array[$1]::uuid[],$1,'scheduled','meeting')", [manager]);
    const slots = await suggestInterviewSlots(client, org, [manager], record.candidateId, now, now);
    assert.equal(slots[0], "2026-11-25T11:00");
    await assert.rejects(requireInterviewSlot(client, org, [], record.candidateId, now), { status: 409 });
    await assert.rejects(requireInterviewSlot(client, org, [manager], "other", new Date("2026-11-25T10:30:00+05:30")), { status: 409 });
    await requireInterviewSlot(client, org, [manager], record.candidateId, new Date("2026-11-25T11:00:00+05:30"));
    const sunday = new Date("2026-11-29T09:00:00+05:30");
    assert.ok((await suggestInterviewSlots(client, org, [], null, sunday, now))[0].startsWith("2026-11-30"));
  } finally { await db.close(); }
});

it("tracks the three-working-day scheduling target separately for later planned rounds", () => {
  const plan = ["Manager", "HR", "Director"];
  const interviews = [{ round: "Manager", status: "done", at: "2026-11-20T09:00:00+05:30", status_at: "2026-11-21T09:00:00+05:30" }];
  assert.deepEqual(overdueInterviewRounds(plan, interviews, "2026-11-19T09:00:00+05:30", now, 3, []), [{ round: "HR", since: interviews[0].status_at }]);
  assert.deepEqual(overdueInterviewRounds(plan, interviews, "2026-11-19T09:00:00+05:30", now, 3, ["2026-11-23"]), []);
  assert.deepEqual(overdueInterviewRounds(plan, [...interviews, { round: "HR", status: "scheduled", at: now.toISOString(), status_at: null }], now.toISOString(), now, 3, []), []);
});
