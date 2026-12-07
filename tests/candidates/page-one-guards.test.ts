import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";

import { addRemark, changeRecordWithHistory } from "../../backend/lib/candidates/actions";
import { addMembers, createPosition, moveMember, updatePosition } from "../../backend/lib/candidates/positions";
import { createRecord } from "../../backend/lib/candidates/records";
import { removePersonData } from "../../backend/lib/candidates/privacy";
import { updatePositionSourcing } from "../../backend/lib/candidates/sourcing";
import { freshDb } from "./db-stub";
import { pgliteSupabase } from "./pglite-supabase";

const org = "11111111-1111-4111-8111-111111111111";
const user = "22222222-2222-4222-8222-222222222222";
const by = { id: user, name: "Recruiter" };
const migration = readFileSync("supabase/migrations/20261129000001_recruitment_page_one_guards.sql", "utf8");

it("atomically retains edits and stage changes, resets stale searches, and blocks destructive RPCs", async () => {
  const db = await freshDb();
  try {
    await db.exec("create role service_role");
    for (const file of ["20261128000004_recruitment_followups", "20261128000005_recruitment_sourcing_reports", "20261129000002_recruitment_configurable_sources"]) {
      await db.exec(readFileSync(`supabase/migrations/${file}.sql`, "utf8"));
    }
    await db.exec(migration);
    await db.exec(migration);
    await db.query("insert into organizations(id) values ($1)", [org]);
    await db.query("insert into auth.users(id) values ($1)", [user]);
    await db.query("insert into users(id, full_name) values ($1, $2)", [user, by.name]);
    const client = pgliteSupabase(db);
    const { record } = await createRecord(client, org, user, { fullName: "Candidate", email: "private@example.test" });
    await changeRecordWithHistory(client, org, by, record.id, { fullName: "Edited Candidate", status: "shortlisted" });
    const changes = await db.query<{ user_id: string; after_value: { fields: string[] } }>(
      "select user_id, after_value from recruitment_audit_log where action = 'record_change' order by created_at");
    assert.ok(changes.rows.some(r => r.user_id === user && r.after_value.fields.includes("full_name")));
    assert.doesNotMatch(JSON.stringify(changes.rows), /private@example|Edited Candidate/);

    const position = await createPosition(client, org, by, { title: "Engineer" });
    await addMembers(client, org, by, position.id, [record.id]);
    const { rows: [member] } = await db.query<{ id: string }>("select id from candidate_position_members where position_id = $1", [position.id]);
    await moveMember(client, org, by, position.id, member.id, "screening_reject", "Not suitable for this role");
    const { rows: [audit] } = await db.query<{ user_id: string; before_value: { stage: string }; after_value: { stage: string } }>(
      "select user_id, before_value, after_value from recruitment_audit_log where action = 'record_change' and entity_type = 'candidate_position_members' order by created_at desc limit 1");
    assert.equal(audit.user_id, user);
    assert.equal(audit.after_value.stage, "screening_reject");
    assert.notEqual(audit.before_value.stage, "screening_reject");

    await updatePositionSourcing(client, org, by, position.id, { action: "search" });
    await updatePositionSourcing(client, org, by, position.id, { action: "complete" });
    await updatePosition(client, org, position.id, { title: "Accountant" }, by);
    await assert.rejects(updatePositionSourcing(client, org, by, position.id, { action: "draft", channel: "job_portal" }), { status: 409 });

    await db.exec(`create function fail_page_one_audit() returns trigger language plpgsql as $$
      begin raise exception 'audit unavailable'; end; $$;
      create trigger fail_page_one_audit before insert on recruitment_audit_log for each row execute function fail_page_one_audit();`);
    await assert.rejects(changeRecordWithHistory(client, org, by, record.id, { fullName: "Lost change" }), /Couldn't save/);
    await assert.rejects(moveMember(client, org, by, position.id, member.id, "sourced", "Recheck"), /Couldn't move/);
    assert.equal((await db.query<{ full_name: string }>("select full_name from candidates where id = $1", [record.candidateId])).rows[0].full_name, "Edited Candidate");
    assert.equal((await db.query<{ stage: string }>("select stage from candidate_position_members where id = $1", [member.id])).rows[0].stage, "screening_reject");
    await db.exec("drop trigger fail_page_one_audit on recruitment_audit_log");
    await db.exec("create trigger fail_page_one_history before insert on candidate_actions for each row execute function fail_page_one_audit()");
    await assert.rejects(addRemark(client, org, by, record.id, "A remark that could not be saved"), /Couldn't save the recruitment history/);
    await db.exec("drop trigger fail_page_one_history on candidate_actions");

    await assert.rejects(db.query("select candidate_purge_records($1, $2::uuid[])", [org, [record.id]]), /retained/);
    await assert.rejects(db.query("select candidate_purge_org($1)", [org]), /retained/);
    assert.equal((await db.query("select id from candidates where id = $1", [record.candidateId])).rows.length, 1);
  } finally {
    await db.close();
  }
});

it("keeps explicit privacy removal available with retention and audit guards installed", async () => {
  const db = await freshDb();
  try {
    await db.exec("create role service_role; create table proctor_tests(id uuid primary key); create table meeting_notes(id uuid primary key)");
    for (const file of ["20260731000002_email_action_tokens", "20261122000002_recruitment_mail", "20261122000003_recruitment_email",
      "20261122000005_candidate_assessments", "20261126000004_interview_analysis_consent", "20261128000003_recruitment_candidate_removal",
      "20261128000004_recruitment_followups", "20261128000005_recruitment_sourcing_reports", "20261129000002_recruitment_configurable_sources"]) {
      await db.exec(readFileSync(`supabase/migrations/${file}.sql`, "utf8"));
    }
    await db.exec(migration);
    await db.exec(readFileSync('supabase/migrations/20261204000003_recruitment_removal_enrichment.sql', 'utf8'));
    await db.query("insert into organizations(id) values ($1)", [org]);
    await db.query("insert into auth.users(id) values ($1)", [user]);
    const client = pgliteSupabase(db);
    const { record } = await createRecord(client, org, user, { fullName: "Remove Me", email: "private@example.test" });
    assert.deepEqual(await removePersonData(client, org, by, record.candidateId, "Candidate requested removal"), { records: 1 });
    const { rows: [person] } = await db.query<{ full_name: string; email: string | null }>("select full_name, email from candidates where id = $1", [record.candidateId]);
    assert.deepEqual(person, { full_name: "Removed on request", email: null });
    const audit = await db.query("select after_value from recruitment_audit_log where action = 'record_change'");
    assert.doesNotMatch(JSON.stringify(audit.rows), /private@example|Remove Me/);
  } finally {
    await db.close();
  }
});
