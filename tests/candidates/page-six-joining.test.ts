import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { addMembers, createPosition, listMembers } from "../../backend/lib/candidates/positions";
import { createRecord } from "../../backend/lib/candidates/records";
import { changeJoiningDate, editBreakup, listHandovers, logContact, markHandoverTaken, recordJoining, retryHandover, runOfferJobs, type FlowDeps } from "../../backend/lib/candidates/hiring";
import { saveRecruitmentConfig } from "../../backend/lib/candidates/requisitions";
import { completeScreeningReview } from "../../backend/lib/candidates/screening-review";
import { freshDb } from "./db-stub";
import { pgliteSupabase } from "./pglite-supabase";

const org = "11111111-1111-4111-8111-111111111111";
const user = "22222222-2222-4222-8222-222222222222";
const director = "33333333-3333-4333-8333-333333333333";
const by = { id: user, name: "HR" };
const migration = readFileSync("supabase/migrations/20261129000005_recruitment_joining.sql", "utf8");

it("changes joining dates atomically, tracks real responses, opens onboarding on time, and synchronises vacancy/request fulfilment", async () => {
  const db = await freshDb();
  try {
    await db.exec("create role service_role");
    await db.exec(migration); await db.exec(migration);
    await db.query("insert into organizations(id) values ($1)", [org]);
    for (const [id, role] of [[user, "hr_head"], [director, "director"]]) {
      await db.query("insert into auth.users(id) values ($1)", [id]);
      await db.query("insert into users(id,full_name,email) values ($1,$2,$3)", [id, role, `${role}@example.test`]);
      await db.query("insert into organization_memberships(organization_id,user_id,role) values ($1,$2,$3)", [org,id,role]);
    }
    const client = pgliteSupabase(db);
    await saveRecruitmentConfig(client, org, { hrHead: { userId: user }, director: { userId: director } });
    const position = await createPosition(client, org, by, { title: "Engineer", openings: 2 });
    const [req] = (await db.query<{ id: string }>("insert into recruitment_requisitions(organization_id,position_id,role_title,status,raised_by,positions) values ($1,$2,'Engineer','approved',$3,2) returning id", [org,position.id,user])).rows;
    const subjects: string[] = [];
    let now = new Date("2026-12-01T09:00:00+05:30");
    const deps: FlowDeps = { appUrl: "https://app.test", now: () => now, async sendEmail(_to, subject) { subjects.push(subject); }, async scorecardLink() { return null; } };
    const seed = async (name: string, target = position, requestId = req.id) => {
      const { record } = await createRecord(client, org, user, { fullName: name, email: `${name}@example.test` });
      await addMembers(client, org, by, target.id, [record.id]);
      const member = (await listMembers(client, org, target.id)).find(m => m.candidateId === record.candidateId)!;
      await completeScreeningReview(client, org, by, member.id, { note: "Screened", currentAnnualCtc: null, expectedAnnualCtc: null });
      await db.query("insert into recruitment_interviews(id,organization_id,candidate_id,position_id,status,at,at_local) values (gen_random_uuid(),$1,$2,$3,'done','2026-11-20T05:30:00Z','2026-11-20T11:00')", [org,record.candidateId,target.id]);
      const [offer] = (await db.query<{ id: string }>("insert into recruitment_offers(organization_id,candidate_id,application_id,position_id,requisition_id,proposed_ctc,status,joining_date,last_contact_at,created_by,created_by_name) values ($1,$2,$3,$4,$5,600000,'accepted','2026-12-10',$6,$7,'HR') returning id", [org,record.candidateId,record.id,target.id,requestId,now,user])).rows;
      await retryHandover(client, org, offer.id, deps);
      return offer;
    };
    const first = await seed("First");
    await db.query("update recruitment_offers set last_contact_at='2026-11-01T00:00:00Z',unanswered_since=null where id=$1",[first.id]);
    await runOfferJobs(client,org,deps,now);
    assert.ok(subjects.some(s=>s.startsWith('No contact logged:')),'no-contact escalation does not require a failed call to be logged');
    await db.query("update recruitment_offers set status='approved',updated_at='2026-11-01T00:00:00Z' where id=$1",[first.id]);
    await runOfferJobs(client,org,deps,now);
    assert.ok(subjects.some(s=>s.startsWith('Approved offer not released:')),'HR Head is alerted when an approved offer is not released');
    await db.query("update recruitment_offers set status='accepted',updated_at=$2 where id=$1",[first.id,now]);

    assert.equal((await listHandovers(client, org))[0].onboardingCase, null);
    await assert.rejects(markHandoverTaken(client, org, by, (await listHandovers(client, org))[0].id), /not open/);
    await assert.rejects(changeJoiningDate(client, org, by, first.id, { joiningDate: "2026-02-30", reason: "Invalid" }, deps), { status: 400 });
    await assert.rejects(changeJoiningDate(client, org, by, first.id, { joiningDate: "2026-12-05", reason: " " }, deps), { status: 400 });
    await assert.rejects(changeJoiningDate(client, director, by, first.id, { joiningDate: "2026-12-05", reason: "Other organisation" }, deps), { status: 404 });
    await db.query("update recruitment_offers set notices='{" + '"week_before":"sent","joining_passed":"sent"' + "}' where id=$1", [first.id]);
    await changeJoiningDate(client, org, by, first.id, { joiningDate: "2026-12-05", reason: "Candidate confirmed" }, deps);
    const [handover] = await listHandovers(client, org);
    assert.equal(handover.joiningDate, "2026-12-05");
    assert.equal(handover.snapshot.joiningDate, "2026-12-05");
    assert.ok((await db.query("select id from recruitment_offer_events where offer_id=$1 and action='joining_date_changed'", [first.id])).rows.length);
    const dates = () => db.query<{ joining_date: string }>("select joining_date::text as joining_date from recruitment_offers where id=$1", [first.id]);
    await db.exec("create function reject_joining_history() returns trigger language plpgsql as $$ begin if new.action='joining_date_changed' then raise exception 'History unavailable'; end if; return new; end $$; create trigger reject_joining_history before insert on recruitment_offer_events for each row execute function reject_joining_history()");
    await assert.rejects(changeJoiningDate(client, org, by, first.id, { joiningDate: "2026-12-06", reason: "Must roll back" }, deps));
    assert.equal(String((await dates()).rows[0].joining_date).slice(0,10), "2026-12-05");
    await db.exec("drop trigger reject_joining_history on recruitment_offer_events");
    await logContact(client, org, by, first.id, "No answer", "no_response");
    await db.query("update recruitment_offers set unanswered_since='2026-11-20T05:30:00Z',last_contact_at='2026-12-01T03:30:00Z' where id=$1", [first.id]);
    await logContact(client, org, by, first.id, "Tried again", "no_response");
    subjects.length = 0;
    await runOfferJobs(client, org, deps, now);
    assert.ok(subjects.some(s => s.startsWith("Candidate silent for 10 days")), "new attempts do not hide candidate silence");
    await logContact(client, org, by, first.id, "Candidate confirmed joining", "reached");
    assert.equal((await db.query<{ unanswered_since: null }>("select unanswered_since from recruitment_offers where id=$1", [first.id])).rows[0].unanswered_since, null);
    now = new Date("2026-12-05T09:00:00+05:30");
    await runOfferJobs(client, org, deps, now);
    await runOfferJobs(client, org, deps, now);
    const due = (await listHandovers(client, org))[0];
    assert.ok(due.onboardingCase?.id);
    assert.equal((await db.query("select id from recruitment_onboarding_cases where offer_id=$1", [first.id])).rows.length, 1);
    await markHandoverTaken(client, org, by, due.id);
    assert.equal((await listHandovers(client, org))[0].onboardingCase?.status, "taken");
    await changeJoiningDate(client, org, by, first.id, { joiningDate: "2026-12-08", reason: "Joining postponed" }, deps);
    assert.equal((await listHandovers(client, org))[0].onboardingCase?.status, "scheduled");
    now = new Date("2026-12-08T09:00:00+05:30");
    await runOfferJobs(client, org, deps, now);
    const resumed = (await listHandovers(client, org))[0];
    assert.equal(resumed.onboardingCase?.id, due.onboardingCase?.id);
    assert.equal(resumed.onboardingCase?.status, "taken", "postponement preserves the case owner");
    const second = await seed("Second");
    await recordJoining(client, org, by, first.id, { outcome: "joined" }, deps);
    assert.equal((await db.query<{ fulfilment_status: string }>("select fulfilment_status from recruitment_requisitions where id=$1", [req.id])).rows[0].fulfilment_status, "open");
    const joining = await Promise.allSettled([recordJoining(client, org, by, second.id, { outcome: "joined" }, deps), recordJoining(client, org, by, second.id, { outcome: "joined" }, deps)]);
    assert.equal(joining.filter(r => r.status === "fulfilled").length, 1, "a repeated joining action is recorded once");
    assert.equal((await db.query<{ fulfilment_status: string }>("select fulfilment_status from recruitment_requisitions where id=$1", [req.id])).rows[0].fulfilment_status, "filled");
    const another = await createPosition(client, org, by, { title: "Another role" });
    const [dropRequest] = (await db.query<{ id: string }>("insert into recruitment_requisitions(organization_id,position_id,role_title,status,raised_by) values ($1,$2,'Another role','approved',$3) returning id", [org,another.id,user])).rows;
    const third = await seed("Third", another, dropRequest.id);
    await changeJoiningDate(client, org, by, third.id, { joiningDate: "2026-12-05", reason: "Confirmed date" }, deps);
    await recordJoining(client, org, by, third.id, { outcome: "dropped", reason: "Counter offer" }, deps);
    assert.equal((await db.query<{ fulfilment_status: string }>("select fulfilment_status from recruitment_requisitions where id=$1", [dropRequest.id])).rows[0].fulfilment_status, "reopened");
    assert.equal((await db.query<{ status: string }>("select status from recruitment_onboarding_cases where offer_id=$1", [third.id])).rows[0].status, "cancelled");
    assert.ok(subjects.some(s => s.startsWith("Dropped before joining")));
  } finally { await db.close(); }
});

it("keeps one two-working-day approval clock across approvers", async () => {
  const db = await freshDb();
  try {
    await db.exec("create role service_role"); await db.exec(migration);
    await db.query("insert into organizations(id) values ($1)", [org]);
    for (const id of [user,director]) {
      await db.query("insert into auth.users(id) values ($1)", [id]);
      await db.query("insert into users(id,email) values ($1,$2)", [id,`${id}@example.test`]);
      await db.query("insert into organization_memberships(organization_id,user_id,role) values ($1,$2,'hr_head')", [org,id]);
    }
    const client = pgliteSupabase(db);
    await saveRecruitmentConfig(client, org, { hrHead: { userId: user }, director: { userId: director } });
    const position = await createPosition(client, org, by, { title: "Engineer" });
    const { record } = await createRecord(client, org, user, { fullName: "Candidate" });
    await db.query("insert into recruitment_interviews(id,organization_id,candidate_id,position_id,status,at,at_local) values (gen_random_uuid(),$1,$2,$3,'done','2026-11-20T05:30:00Z','2026-11-20T11:00')", [org,record.candidateId,position.id]);
    await db.query("insert into recruitment_offers(organization_id,candidate_id,position_id,proposed_ctc,status,current_level,current_approver_id,created_at,approval_started_at,level_entered_at) values ($1,$2,$3,600000,'pending','director',$4,'2026-11-20T03:30:00Z','2026-11-20T03:30:00Z','2026-11-24T03:30:00Z')", [org,record.candidateId,position.id,director]);
    const subjects: string[] = [];
    const deps: FlowDeps = { appUrl: "https://app.test", async sendEmail(_to,subject) { subjects.push(subject); }, async scorecardLink() { return null; } };
    await runOfferJobs(client, org, deps, new Date("2026-11-24T04:30:00Z"));
    assert.ok(subjects.some(s => s.startsWith("Overall offer approval overdue")), "a new approver does not restart the chain deadline");
    subjects.length = 0;
    await runOfferJobs(client, org, deps, new Date("2026-11-24T05:30:00Z"));
    assert.equal(subjects.length, 0);
    const [offer] = (await db.query<{ id: string }>("select id from recruitment_offers")).rows;
    const revisedAt = new Date("2026-11-24T06:30:00Z");
    await editBreakup(client, org, by, offer.id, { breakup: { Basic: 30000 } }, { ...deps, now: () => revisedAt });
    const [revised] = (await db.query<{ approval_started_at: Date }>("select approval_started_at from recruitment_offers where id=$1", [offer.id])).rows;
    assert.equal(+new Date(revised.approval_started_at), +revisedAt, "a new salary approval revision starts a new overall cycle");
    subjects.length = 0;
    await runOfferJobs(client, org, deps, new Date("2026-11-24T07:30:00Z"));
    assert.equal(subjects.length, 0);
  } finally { await db.close(); }
});
