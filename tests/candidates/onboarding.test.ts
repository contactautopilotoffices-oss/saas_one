import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createClient } from "@supabase/supabase-js";
import { respondOnPage, retryHandover, runOfferJobs } from "../../backend/lib/candidates/hiring";
import { listOnboarding, onboardingInput, removeOnboarding, writeOnboarding } from "../../backend/lib/candidates/onboarding";
import { createPosition } from "../../backend/lib/candidates/positions";
import { createRecord } from "../../backend/lib/candidates/records";
import { freshDb } from "./db-stub";
import { pgliteSupabase } from "./pglite-supabase";
import { candidateDocuments, onboardingFile, verifyDocumentInvite } from "../../backend/lib/candidates/onboarding-documents";
import { deliverDocumentMail } from "../../backend/lib/candidates/onboarding-document-mail";

const sql = (file: string) => readFileSync(`supabase/migrations/${file}`, "utf8");
const employeeSchema = sql("20260910000001_hr_ticketing_module.sql");
const employeeProfiles = employeeSchema.slice(employeeSchema.indexOf("CREATE TABLE IF NOT EXISTS public.employee_profiles"), employeeSchema.indexOf("-- 2. HR Ticket Categories Master"));

test("the HR onboarding queue requests both sort fields when loading an empty list", async () => {
  const org = randomUUID(), actor = randomUUID();
  let requests = 0;
  const client = createClient("https://example.test", "test-key", {
    global: { fetch: async (url, init) => {
      const request = new Request(url, init);
      const { pathname, searchParams } = new URL(request.url);
      assert.equal(pathname, "/rest/v1/rpc/mh2_hr_queue");
      assert.deepEqual(await request.json(), { p_org: org, p_actor: actor });
      assert.equal(searchParams.get("order"), "created_at.desc,id.asc");
      const fields = searchParams.get("select")!.split(",");
      assert.ok(fields.includes("created_at") && fields.includes("id"));
      requests++;
      return Response.json([]);
    } },
  });
  assert.deepEqual(await listOnboarding(client, org, actor), []);
  assert.equal(requests, 1);
});

test("onboards accepted and manual hires with tenant, checklist, and employee activation safeguards", async () => {
  const db = await freshDb();
  try {
    await db.exec("create role service_role");
    await db.exec(employeeProfiles);
    await db.exec(sql("20261129000005_recruitment_joining.sql"));
    await db.exec(sql("20261204000001_recruitment_hr_onboarding.sql"));
    await db.exec(sql("20261204000005_recruitment_onboarding_removal.sql"));
    await db.exec(sql("20261205000003_recruitment_salary_onboarding.sql"));
    await db.exec(sql("20261206000002_onboarding_activation_requires_offer.sql"));
    await db.exec("do $$ begin if to_regtype('public.app_role') is null then create type public.app_role as enum ('hr'); end if; end $$");
    await db.exec(sql("20261206000003_mh2_prejoining_and_payroll.sql"));
    await db.exec("create table if not exists properties(id uuid primary key,organization_id uuid); alter table properties add column if not exists name text,add column if not exists code text; create table if not exists property_memberships(property_id uuid,organization_id uuid,user_id uuid,is_active boolean default true)");
    await db.exec(sql("20261206000004_mh2_document_collection.sql"));
    await db.exec(sql("20261206000007_onboarding_document_channel_settings.sql"));
    process.env.MH2_DOCUMENT_KEY = randomBytes(32).toString("base64");
    process.env.NEXT_PUBLIC_APP_URL = "https://example.test";
    const org = randomUUID();
    const otherOrg = randomUUID();
    const actor = { id: randomUUID(), name: "HR" };
    await db.query("insert into organizations(id) values ($1), ($2)", [org, otherOrg]);
    await db.query("insert into auth.users(id) values ($1)", [actor.id]);
    await db.query("insert into users(id, full_name) values ($1, 'HR')", [actor.id]);
    await db.query("insert into organization_memberships(organization_id,user_id,role) values ($1,$2,'hr')", [org, actor.id]);
    const [privileges] = (await db.query(`select
      has_table_privilege('authenticated', 'recruitment_onboarding_queue', 'select') as queue,
      has_function_privilege('anon', 'recruitment_write_onboarding(uuid, uuid, text, jsonb)', 'execute') as write,
      has_function_privilege('authenticated', 'recruitment_remove_onboarding(uuid, uuid)', 'execute') as remove,
      has_table_privilege('authenticated','mh2_document_versions','select') as files,
      has_table_privilege('service_role','mh2_document_reads','delete') as erase_reads,
      has_function_privilege('anon','mh2_document_file(uuid,uuid,uuid,uuid,text,text,text,text,uuid)','execute') as file_rpc`)).rows;
    assert.deepEqual(privileges, { queue:false, write:false, remove:false, files:false, erase_reads:false, file_rpc:false });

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
    assert.deepEqual(await listOnboarding(client, org), []);
    // An existing salary-preparation case must survive the transition to an accepted offer.
    const itemId = randomUUID();
    const item = { id: itemId, kind: "document", label: "Signed appointment letter", required: true, appointmentLetter:true as const };
    const [legacy] = (await db.query<{id:string}>(`insert into recruitment_onboarding_cases(organization_id,salary_member_id,checklist)
      values ($1,$2,$3) returning id`, [org, member, JSON.stringify([{...item,status:'pending'}])])).rows;
    await assert.rejects(write({action:'start',id:legacy.id}), /Wait for LOI acceptance/);
    const offerToken = randomUUID().replaceAll('-', '');
    await db.query(`insert into recruitment_offers(id, organization_id, candidate_id, position_id, proposed_ctc, status, joining_date, public_token)
      values ($1, $2, $3, $4, 600000, 'released', '2099-02-22', $5)`, [offer, org, record.candidateId, role.id, offerToken]);
    const deps = { sendEmail: async () => {}, scorecardLink: async () => null, appUrl: "https://example.test" };
    assert.deepEqual(await respondOnPage(client, offerToken, {response: 'accepted', joiner: {dateOfBirth: '1998-08-02', gender: 'Female', currentAddress: '9 Park Street, Powai, Mumbai', phone: '9820011225', noticePeriodDays: 0}}, deps), {status:'accepted'});
    const [draft] = await listOnboarding(client, org);
    assert.equal(draft.id, legacy.id);
    assert.ok(draft.started_at);
    assert.equal(draft.activated_at, null);
    await retryHandover(client, org, offer);
    assert.equal((await listOnboarding(client, org)).length, 1);
    assert.deepEqual((await db.query("select * from hr_payroll_joiners")).rows, []);
    assert.equal((await listOnboarding(client, org))[0].person.name, "Mira Sharma");
    assert.deepEqual(await listOnboarding(client, otherOrg), []);
    await assert.rejects(write({ action: "start", offerId: offer }, otherOrg), { status: 404 });

    const started = await write({ action: "start", offerId: offer });
    assert.equal(started.id, legacy.id);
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
    assert.equal(finalized.portal_enabled,true);
    await assert.rejects(review(finalized.revision, "received"),{status:403});
    const pdf = Buffer.from("%PDF-1.4\nsynthetic test only\n%%EOF");
    const scope = {org,id:started.id,item:itemId,actor:actor.id,email:null,purpose:"appointment" as const};
    const candidate = {...scope,actor:null,email:"mira@example.test",purpose:"submission" as const,original:null as string | null};
    await assert.rejects(onboardingFile(client,scope,pdf),{status:403});
    await db.query("update organization_memberships set role='hr_head' where user_id=$1 and organization_id=$2",[actor.id,org]);
    await assert.rejects(onboardingFile(client,scope,pdf),{status:403});
    await db.query("update organization_memberships set role='hr_ops' where user_id=$1 and organization_id=$2",[actor.id,org]);
    await assert.rejects(onboardingFile(client,scope,pdf),{status:403});
    const site = randomUUID();
    await db.query("insert into properties(id,organization_id,name,code) values($1,$2,'Mumbai','MUM')",[site,org]);
    await db.query("insert into property_memberships(organization_id,user_id,property_id,is_active) values($1,$2,$3,true)",[org,actor.id,site]);
    await db.query("update candidate_positions set location='Mumbai' where organization_id=$1 and id=$2",[org,role.id]);
    await assert.rejects(review(finalized.revision, "received"),/candidate to upload/);
    await assert.rejects(onboardingFile(client,candidate,pdf),{status:409});
    await onboardingFile(client,scope,pdf);
    candidate.original = (await listOnboarding(client,org))[0].checklist[0].originalId!;
    await assert.rejects(onboardingFile(client,{...candidate,original:randomUUID()},pdf),{status:409});
    await assert.rejects(onboardingFile(client,{...scope,org:otherOrg}),{status:404});
    assert.deepEqual((await onboardingFile(client,{...candidate,purpose:"appointment"}))?.bytes,pdf);
    let token = "";
    await assert.rejects(deliverDocumentMail(client,async()=>{throw new Error("Test mailbox offline")}),/offline/);
    assert.equal(await deliverDocumentMail(client,async()=>assert.fail("Failed mail must back off")),"empty");
    await db.query("update mh2_document_mail set due_at=now() where case_id=$1",[started.id]);
    assert.equal(await deliverDocumentMail(client,async (_db,_org,to,_sub,html)=>{
      assert.equal(to,candidate.email);
      token = new URL(/href="([^"]+)"/.exec(html)![1]).hash.slice(1);
    }),"sent");
    assert.throws(()=>verifyDocumentInvite(token,Date.now()+8*86400_000),{status:404});
    assert.equal((await candidateDocuments(client,token)).items[0].hasOriginal,true);
    await db.query("update recruitment_onboarding_cases set status='cancelled' where id=$1",[started.id]);
    await assert.rejects(candidateDocuments(client,token),{status:404});
    await db.query("update recruitment_onboarding_cases set status='open',onboarding_removed_at=now() where id=$1",[started.id]);
    await assert.rejects(candidateDocuments(client,token),{status:404});
    await db.query("update recruitment_onboarding_cases set onboarding_removed_at=null where id=$1",[started.id]);
    await db.query("update candidates set email='changed@example.test' where id=$1",[record.candidateId]);
    await assert.rejects(candidateDocuments(client,token),{status:404});
    await db.query("update candidates set email=$1 where id=$2",[candidate.email,record.candidateId]);
    for (let reminder=1; reminder<=2; reminder++) {
      assert.equal(await deliverDocumentMail(client,async()=>assert.fail("Reminder sent too early")),"empty");
      const [timing] = (await db.query<{tomorrow:boolean}>("select due_at between now()+interval '23 hours 59 minutes' and now()+interval '24 hours 1 minute' as tomorrow from mh2_document_mail where case_id=$1",[started.id])).rows;
      assert.equal(timing.tomorrow,true);
      await db.query("update mh2_document_mail set due_at=now() where case_id=$1",[started.id]);
      if (reminder === 1) {
        await db.query("select save_hrms_notifications($1,0,$2)",[org,JSON.stringify({onboarding_document_reminder:["email"]})]);
        assert.equal(await deliverDocumentMail(client,async()=>assert.fail("Muted reminder was sent")),"skipped");
        await db.query("select save_hrms_notifications($1,1,$2)",[org,"{}"]);
      } else {
        assert.equal(await deliverDocumentMail(client,async (_db,_org,_to,subject)=>{assert.match(subject,/Reminder/)}),"sent");
      }
    }
    assert.equal(await deliverDocumentMail(client,async()=>assert.fail("Unexpected third reminder")),"empty");
    await assert.rejects(onboardingFile(client,{...candidate,email:"other@example.test"},pdf),{status:404});
    await assert.rejects(onboardingFile(client,candidate,Buffer.from("not an image")),{status:400});
    await onboardingFile(client,candidate,pdf);
    await assert.rejects(onboardingFile(client,candidate,pdf),{status:409});
    const [received] = await listOnboarding(client,org);
    assert.equal(received.checklist[0].status,"received");
    await assert.rejects(review(received.revision, "rejected"), /available action/);
    const rejected = await review(received.revision, "rejected", "Send a readable copy");
    assert.equal(rejected.checklist[0].note, "Send a readable copy");
    assert.equal((await candidateDocuments(client,token)).items[0].note,"Send a readable copy");
    assert.equal(await deliverDocumentMail(client,async (_db,_org,to,subject,html)=>{
      assert.equal(to,candidate.email);
      assert.match(subject,/correct/);
      assert.match(html,/Send a readable copy/);
    }),"sent");
    await onboardingFile(client,candidate,Buffer.from("%PDF-1.4\nreplacement\n%%EOF"));
    const [replacement] = await listOnboarding(client,org);
    const versions = await db.query<{ciphertext:string}>("select ciphertext from mh2_document_versions where case_id=$1",[started.id]);
    assert.equal(versions.rows.length,3);
    assert.ok(versions.rows.every(v=>!Buffer.from(v.ciphertext,"base64").includes(Buffer.from("%PDF"))));
    const file = await onboardingFile(client,{...scope,purpose:"submission"});
    assert.match(file!.bytes.toString(),/replacement/);
    assert.equal((await db.query("select id from mh2_document_reads")).rows.length,2);
    const verified = await review(replacement.revision, "verified");

    const activate = (revision: number, actualJoiningDate = "2025-02-01") => write({ action: "activate", id: started.id, revision, actualJoiningDate });
    await db.query("update organization_memberships set role='hr_head' where user_id=$1 and organization_id=$2",[actor.id,org]);
    assert.ok(await onboardingFile(client,{...scope,purpose:"submission"}));
    await assert.rejects(activate(verified.revision), {status:403});
    await db.query("update organization_memberships set role='hr_ops' where user_id=$1 and organization_id=$2", [actor.id,org]);
    assert.ok(await onboardingFile(client,{...scope,purpose:"submission"}));
    await assert.rejects(activate(verified.revision), /joined in Offers/);
    await db.query("update recruitment_offers set status='joined', joined_at=now() where id=$1", [offer]);
    await assert.rejects(activate(verified.revision, "2099-02-01"), /today or earlier/);
    const [one, two] = await Promise.all([activate(verified.revision), activate(verified.revision)]);
    assert.ok(one.activated_at);
    await assert.rejects(candidateDocuments(client,token),{status:404});
    await assert.rejects(onboardingFile(client,{...candidate,purpose:"appointment"}),{status:404});
    assert.equal(new Date(one.actual_joining_date!).toISOString().slice(0,10), "2025-02-01");
    assert.deepEqual((await db.query("select effective_date::text,confirmed_by from hr_payroll_joiners")).rows,
      [{effective_date:"2025-02-01",confirmed_by:actor.id}]);
    await assert.rejects(activate(verified.revision, "2025-02-02"), /already confirmed/);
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
    const manualActive = await write({ action: "activate", id: manual.id, revision: manualFinal.revision, actualJoiningDate: "2025-01-03" });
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
    assert.deepEqual(await listOnboarding(client,org).then(rows => rows.filter(r => r.candidate_id === second.candidateId)), []);
    await db.query(`insert into recruitment_offers(id, organization_id, candidate_id, position_id, proposed_ctc, status, joining_date)
      values ($1, $2, $3, $4, 600000, 'accepted', '2025-01-02')`, [unstartedOffer, org, second.candidateId, role.id]);
    assert.equal((await listOnboarding(client, org)).find(row => row.id === unstartedOffer)?.case_id, null);
    assert.equal((await listOnboarding(client, org)).filter(row => row.candidate_id === second.candidateId).length, 1);

    assert.equal(await remove(unstartedOffer), 1);
    assert.deepEqual(await client.rpc("recruitment_open_onboarding", { p_org: org, p_offer: unstartedOffer, p_now: "2025-01-03T00:00:00Z" }),
      { data: null, error: null });
    await runOfferJobs(client, org, { sendEmail: async () => {}, scorecardLink: async () => null, appUrl: "https://example.test" }, new Date("2025-01-01T00:00:00Z"));
    assert.deepEqual((await db.query("select id from recruitment_handovers where offer_id=$1", [unstartedOffer])).rows, []);

    const cleanOffer = randomUUID();
    const freshToken = randomUUID().replaceAll("-", "");
    const { record: newHire } = await createRecord(client,org,actor.id,{fullName:"New Hire",email:"new@example.test"});
    await db.query(`insert into recruitment_interviews(id,organization_id,candidate_id,position_id,status,at,at_local)
      values (gen_random_uuid(),$1,$2,$3,'done','2025-01-01T05:30:00Z','2025-01-01T11:00')`,[org,newHire.candidateId,role.id]);
    await db.query(`insert into recruitment_offers(id,organization_id,candidate_id,position_id,proposed_ctc,status,joining_date,public_token)
      values ($1,$2,$3,$4,650000,'released','2099-06-01',$5)`, [cleanOffer,org,newHire.candidateId,role.id,freshToken]);
    await respondOnPage(client,freshToken,{response:"accepted",joiner:{dateOfBirth:"1997-11-30",gender:"Male",currentAddress:"3 Station Road, Thane West",phone:"9820011226",noticePeriodDays:60}},deps);
    await retryHandover(client,org,cleanOffer);
    const pending = (await listOnboarding(client,org)).filter(row => row.offer_id === cleanOffer);
    assert.equal(pending.length,1);
    assert.ok(pending[0].case_id && pending[0].started_at);
    assert.equal(pending[0].actual_joining_date,null);
  } finally {
    await db.close();
  }
});
