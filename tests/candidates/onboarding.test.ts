import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runOfferJobs } from "../../backend/lib/candidates/hiring";
import { listOnboarding, onboardingInput, removeOnboarding, writeOnboarding } from "../../backend/lib/candidates/onboarding";
import { createPosition } from "../../backend/lib/candidates/positions";
import { createRecord } from "../../backend/lib/candidates/records";
import { freshDb } from "./db-stub";
import { pgliteSupabase } from "./pglite-supabase";

const sql = (file: string) => readFileSync(`supabase/migrations/${file}`, "utf8");
const employeeSchema = sql("20260910000001_hr_ticketing_module.sql");
const employeeProfiles = employeeSchema.slice(employeeSchema.indexOf("CREATE TABLE IF NOT EXISTS public.employee_profiles"), employeeSchema.indexOf("-- 2. HR Ticket Categories Master"));

test("onboards accepted and manual hires with tenant, checklist, and employee activation safeguards", async () => {
  const db = await freshDb();
  try {
    await db.exec("create role service_role");
    await db.exec(employeeProfiles);
    await db.exec(sql("20261129000005_recruitment_joining.sql"));
    await db.exec(sql("20261204000001_recruitment_hr_onboarding.sql"));
    await db.exec(sql("20261204000005_recruitment_onboarding_removal.sql"));
    await db.exec(sql("20261205000003_recruitment_salary_onboarding.sql"));
    const org = randomUUID();
    const otherOrg = randomUUID();
    const actor = { id: randomUUID(), name: "HR" };
    await db.query("insert into organizations(id) values ($1), ($2)", [org, otherOrg]);
    await db.query("insert into auth.users(id) values ($1)", [actor.id]);
    await db.query("insert into users(id, full_name) values ($1, 'HR')", [actor.id]);
    const [privileges] = (await db.query(`select
      has_table_privilege('authenticated', 'recruitment_onboarding_queue', 'select') as queue,
      has_function_privilege('anon', 'recruitment_write_onboarding(uuid, uuid, text, jsonb)', 'execute') as write,
      has_function_privilege('authenticated', 'recruitment_remove_onboarding(uuid, uuid)', 'execute') as remove`)).rows;
    assert.deepEqual(privileges, { queue: false, write: false, remove: false });

    const client = pgliteSupabase(db);
    const write = (body: unknown, orgId = org) => writeOnboarding(client, orgId, actor, onboardingInput.parse(body));
    const role = await createPosition(client, org, actor, { title: "Engineer", department: "Operations" });
    const { record } = await createRecord(client, org, actor.id, { fullName: "Mira Sharma", email: "mira@example.test" });
    await db.query(`insert into recruitment_interviews(id, organization_id, candidate_id, position_id, status, at, at_local)
      values (gen_random_uuid(), $1, $2, $3, 'done', '2025-01-01T05:30:00Z', '2025-01-01T11:00')`, [org, record.candidateId, role.id]);
    const offer = randomUUID();
    const member = randomUUID();
    await db.query(`insert into candidate_position_members(id,organization_id,position_id,candidate_id,stage)
      values ($1,$2,$3,$4,'salary_completed')`, [member, org, role.id, record.candidateId]);
    const [ready] = await listOnboarding(client, org);
    assert.equal(ready.ready_member_id, member);
    assert.ok(ready.salary_completed_at);
    await assert.rejects(write({ action: "addToOffered", memberId: member }, otherOrg), { status: 409 });
    const added = await write({ action: "addToOffered", memberId: member });
    assert.equal(added.ready_member_id, null);
    assert.equal(added.candidate_id, record.candidateId);
    assert.equal(added.position_id, role.id);
    assert.equal((await write({ action: "addToOffered", memberId: member })).id, added.id);
    const early = await write({ action: "start", id: added.id });
    assert.ok(early.started_at);
    const itemId = randomUUID();
    const item = { id: itemId, kind: "document", label: "ID proof", required: true };
    await write({ action: "setup", id: early.id, revision: early.revision, items: [item],
      previousJoiningDate: null, joiningDate: null, finalize: false });
    await db.query(`insert into recruitment_offers(id, organization_id, candidate_id, position_id, proposed_ctc, status, joining_date)
      values ($1, $2, $3, $4, 600000, 'released', '2099-02-22')`, [offer, org, record.candidateId, role.id]);
    await assert.rejects(db.query("update recruitment_onboarding_cases set activated_at=now() where id=$1", [early.id]), /joining outcome/);
    await db.query("update recruitment_offers set status='accepted' where id=$1", [offer]);
    assert.equal((await listOnboarding(client, org))[0].person.name, "Mira Sharma");
    assert.deepEqual(await listOnboarding(client, otherOrg), []);
    await assert.rejects(write({ action: "start", offerId: offer }, otherOrg), { status: 404 });

    const started = await write({ action: "start", offerId: offer });
    assert.equal(started.id, added.id);
    assert.ok(started.started_at);
    assert.equal((await write({ action: "start", offerId: offer })).id, started.id);
    assert.equal((await listOnboarding(client, org)).length, 1);
    assert.equal(started.checklist[0].id, itemId);
    const expected = { id: started.id, revision: started.revision };
    const setup = {
      action: "setup", ...expected, joiningDate: "2025-01-02", previousJoiningDate: "2099-02-22",
      items: [item], reason: "Confirmed earlier joining date", finalize: true,
    };
    await assert.rejects(write({ ...setup, previousJoiningDate: "2099-02-21" }), /joining date changed/);
    await assert.rejects(write(setup, otherOrg), { status: 404 });
    const finalized = await write(setup);
    assert.ok(finalized.finalized_at);
    assert.equal(finalized.checklist[0].status, "pending");
    assert.equal((await db.query<{ joining_date: string }>("select joining_date::text from recruitment_offers where id=$1", [offer])).rows[0].joining_date, "2025-01-02");
    const review = (revision: number, status: string, note?: string) =>
      write({ action: "review", id: started.id, revision, itemId, status, note });
    await assert.rejects(review(expected.revision, "received"), /case changed/);
    await assert.rejects(review(finalized.revision, "verified"), /available action/);
    const received = await review(finalized.revision, "received");
    await assert.rejects(review(received.revision, "rejected"), /available action/);
    const rejected = await review(received.revision, "rejected", "Send a readable copy");
    assert.equal(rejected.checklist[0].note, "Send a readable copy");
    const replacement = await review(rejected.revision, "received");

    const activate = (revision: number) => write({ action: "activate", id: started.id, revision });
    await assert.rejects(activate(replacement.revision), /joined in Offers/);
    await db.query("update recruitment_offers set status='joined', joined_at=now() where id=$1", [offer]);
    await assert.rejects(activate(replacement.revision), /required item/);
    const verified = await review(replacement.revision, "verified");
    const [one, two] = await Promise.all([activate(verified.revision), activate(verified.revision)]);
    assert.ok(one.activated_at);
    assert.ok(one.employee_profile_id);
    assert.equal(one.employee_profile_id, two.employee_profile_id);
    assert.deepEqual((await db.query(`select employee_code, first_name, last_name, email, designation, is_active, user_id
      from employee_profiles where organization_id=$1`, [org])).rows, [{
      employee_code: "E001", first_name: "Mira", last_name: "Sharma", email: "mira@example.test",
      designation: "Engineer", is_active: true, user_id: null,
    }]);

    const addManual = { action: "add", person: { name: "Sam", email: "SAM@example.test", role: "Coordinator" }, joiningDate: null };
    const manual = await write(addManual);
    await assert.rejects(write(addManual), /already has a manual onboarding case/);
    assert.equal((await write(addManual, otherOrg)).person.email, "sam@example.test");
    const manualStarted = await write({ action: "start", id: manual.id });
    await assert.rejects(write({ ...setup, id: manual.id, revision: manualStarted.revision, joiningDate: null, previousJoiningDate: null }), /Set a joining date/);
    const manualFinal = await write({
      action: "setup", id: manual.id, revision: manualStarted.revision, joiningDate: "2025-01-02",
      previousJoiningDate: null, items: [], finalize: true,
    });
    const manualActive = await write({ action: "activate", id: manual.id, revision: manualFinal.revision });
    assert.ok(manualActive.activated_at);
    assert.notEqual(manualActive.employee_profile_id, one.employee_profile_id);

    const remove = (id: string, orgId = org) => removeOnboarding(client, orgId, actor, id);
    await assert.rejects(remove(one.id, otherOrg), { status: 404 });
    assert.equal(await remove(one.id), 1);
    assert.equal(await remove(manual.id), 1);
    assert.deepEqual(await listOnboarding(client, org), []);
    assert.equal((await listOnboarding(client, otherOrg)).length, 1);
    await assert.rejects(write({ action: "start", offerId: offer }), { status: 404 });
    assert.deepEqual((await db.query(`select o.status, p.full_name, e.is_active from recruitment_offers o
      join candidates p on p.id=o.candidate_id join employee_profiles e on e.id=$2 where o.id=$1`, [offer, one.employee_profile_id])).rows,
    [{ status: "joined", full_name: "Mira Sharma", is_active: true }]);
    assert.ok((await write(addManual)).id !== manual.id);

    const { record: second } = await createRecord(client, org, actor.id, { fullName: "Unstarted Hire", email: "unstarted@example.test" });
    await db.query(`insert into recruitment_interviews(id, organization_id, candidate_id, position_id, status, at, at_local)
      values (gen_random_uuid(), $1, $2, $3, 'done', '2025-01-01T05:30:00Z', '2025-01-01T11:00')`, [org, second.candidateId, role.id]);
    const unstartedOffer = randomUUID();
    const secondMember = randomUUID();
    await db.query("insert into candidate_position_members(id,organization_id,position_id,candidate_id,stage) values ($1,$2,$3,$4,'salary_completed')",
      [secondMember,org,role.id,second.candidateId]);
    assert.ok((await listOnboarding(client,org)).some(r => r.ready_member_id === secondMember));
    await db.query(`insert into recruitment_offers(id, organization_id, candidate_id, position_id, proposed_ctc, status, joining_date)
      values ($1, $2, $3, $4, 600000, 'accepted', '2025-01-02')`, [unstartedOffer, org, second.candidateId, role.id]);
    assert.equal((await listOnboarding(client, org)).find(row => row.id === unstartedOffer)?.case_id, null);
    assert.equal((await listOnboarding(client, org)).filter(row => row.candidate_id === second.candidateId).length, 1);
    await assert.rejects(write({action:"addToOffered",memberId:secondMember}), {status:409});
    assert.equal(await remove(unstartedOffer), 1);
    assert.deepEqual(await client.rpc("recruitment_open_onboarding", { p_org: org, p_offer: unstartedOffer, p_now: "2025-01-03T00:00:00Z" }),
      { data: null, error: null });
    await runOfferJobs(client, org, { sendEmail: async () => {}, scorecardLink: async () => null, appUrl: "https://example.test" }, new Date("2025-01-01T00:00:00Z"));
    assert.deepEqual((await db.query("select id from recruitment_handovers where offer_id=$1", [unstartedOffer])).rows, []);
  } finally {
    await db.close();
  }
});
