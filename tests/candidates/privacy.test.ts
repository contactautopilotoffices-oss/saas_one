import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { candidateRoleFacts, resolveCandidateAccess } from "../../backend/lib/candidates/access";
import { personalLink, publicForm } from "../../backend/lib/candidates/applications";
import { getEnrichment } from "../../backend/lib/candidates/enrichment";
import { createPosition } from "../../backend/lib/candidates/positions";
import { removeArchivedPersonData, removePersonData } from "../../backend/lib/candidates/privacy";
import { createRecord, deleteRecord, matchingArchivedRecordIds, restoreRecord } from "../../backend/lib/candidates/records";
import { prepareResumeUploads, type ResumeStorage } from "../../backend/lib/candidates/resumes";
import { freshDb } from "./db-stub";
import { pgliteSupabase } from "./pglite-supabase";

const ORG = "00000000-0000-0000-0000-00000000000a";
const OTHER = "00000000-0000-0000-0000-00000000000b";
const ACTOR = "00000000-0000-0000-0000-000000000031";

test("all HR roles can manage candidate data while recruiter and organisation-wide permissions stay separate", () => {
  for (const role of ["org_super_admin", "tech", "director", "manager"]) {
    const facts = { isMasterAdmin: true, orgRoles: [role] };
    assert.equal(resolveCandidateAccess(facts), false);
    assert.equal(resolveCandidateAccess(facts, "hr"), false);
    assert.equal(resolveCandidateAccess(facts, "candidate_data"), false);
    assert.equal(resolveCandidateAccess(facts, "remove_data"), false);
  }
  assert.equal(resolveCandidateAccess({ isMasterAdmin: false, orgRoles: ["hr_ops"] }, "hr"), true);
  assert.equal(resolveCandidateAccess({ isMasterAdmin: false, orgRoles: ["hr_ops"] }, "remove_data"), false);
  assert.equal(resolveCandidateAccess({ isMasterAdmin: false, orgRoles: ["hr_head"] }, "remove_data"), true);
  for (const role of ["hr", "hr_ops", "hr_head", "hr_manager"]) {
    assert.equal(resolveCandidateAccess({ isMasterAdmin: false, orgRoles: [role] }, "candidate_data"), true);
  }
  const recruiter = { isMasterAdmin: false, orgRoles: ["recruiter"] };
  assert.equal(resolveCandidateAccess(recruiter), true);
  assert.equal(resolveCandidateAccess(recruiter, "candidate_data"), false);
});

test("candidate removal closes links, retries failed storage, and erases only the scoped candidate once", async () => {
  const db = await freshDb();
  try {
    await db.exec("create role service_role");
    await db.exec("create table public.proctor_tests (id uuid primary key); create table public.meeting_notes (id uuid primary key)");
    for (const migration of [
      "20260731000002_email_action_tokens.sql",
      "20261122000002_recruitment_mail.sql",
      "20261122000003_recruitment_email.sql",
      "20261122000005_candidate_assessments.sql",
      "20261126000004_interview_analysis_consent.sql",
      "20261128000003_recruitment_candidate_removal.sql",
      "20261204000003_recruitment_removal_enrichment.sql",
    ]) await db.exec(readFileSync(`supabase/migrations/${migration}`, "utf8"));
    const { rows: privileges } = await db.query(`select
      has_function_privilege('authenticated', 'public.recruitment_remove_candidate(uuid,uuid,uuid,text,jsonb)', 'EXECUTE') as browser,
      has_function_privilege('service_role', 'public.recruitment_remove_candidate(uuid,uuid,uuid,text,jsonb)', 'EXECUTE') as server`);
    assert.deepEqual(privileges, [{ browser: false, server: true }]);
    await db.query("insert into public.organizations (id) values ($1), ($2)", [ORG, OTHER]);
    await db.query("insert into auth.users (id) values ($1)", [ACTOR]);
    await db.query(`insert into organization_memberships (organization_id, user_id, role, is_active)
      values ($1, $3, 'hr_ops', true), ($2, $3, 'hr_manager', false)`, [ORG, OTHER, ACTOR]);
    const client = pgliteSupabase(db);
    const organizationRoles = await candidateRoleFacts(ACTOR, ORG, client);
    const otherRoles = await candidateRoleFacts(ACTOR, OTHER, client);
    assert.ok(organizationRoles && resolveCandidateAccess(organizationRoles, "candidate_data"));
    assert.ok(otherRoles && !resolveCandidateAccess(otherRoles, "candidate_data"));
    const by = { id: ACTOR, name: "HR Head" };
    const profile = { fullName: "Remove Me", email: "remove@example.test", currentInhand: 1000, alternatePhone: "9876543210", state: "Goa",
      dateOfBirth: "1990-01-01", currentAnnualCtc: 1200000, legacyNotes: "Private certification", certifications: ["Safety"] };
    const { record } = await createRecord(client, ORG, ACTOR, profile);
    const { record: other } = await createRecord(client, OTHER, ACTOR, { fullName: "Keep Me", email: "keep@example.test" });
    assert.deepEqual((await getEnrichment(client, ORG, record.id)).resumes, []);
    await db.exec("alter table candidate_source_resumes rename to test_missing_source_resumes");
    await assert.rejects(getEnrichment(client, ORG, record.id), {
      status: 503, message: "Apply migration 20261129000016_candidate_enrichment.sql to load source fields.",
    });
    await db.exec("alter table test_missing_source_resumes rename to candidate_source_resumes");
    const position = await createPosition(client, ORG, by, { title: "Test role" });
    await db.query(`insert into public.recruitment_interviews (id, organization_id, candidate_id, position_id, at, at_local, status)
      values (gen_random_uuid(), $1, $2, $3, now(), '2026-11-28T10:00', 'done')`, [ORG, record.candidateId, position.id]);
    const { rows: [offer] } = await db.query<{ id: string }>(`insert into public.recruitment_offers
      (organization_id, candidate_id, position_id, proposed_ctc, status, letter) values ($1, $2, $3, 120000, 'accepted', 'Private LOI') returning id`,
      [ORG, record.candidateId, position.id]);
    await db.query(`insert into public.recruitment_handovers (organization_id, offer_id, candidate_id, snapshot)
      values ($1, $2, $3, '{"email":"remove@example.test"}')`, [ORG, offer.id, record.candidateId]);
    await db.query("insert into public.users (id) values ($1)", [ACTOR]);
    await db.query(`insert into public.email_action_tokens (organization_id, user_id, entity_type, entity_id, action, token_hash, payload, expires_at)
      values ($1, $2, 'recruitment_offer', $3, 'decide', 'fixture', '{"name":"Remove Me"}', now() + interval '1 day')`, [ORG, ACTOR, offer.id]);
    const link = await personalLink(client, ORG, { candidateId: record.candidateId, applicationId: record.id, positionId: null, createdBy: ACTOR });
    assert.ok(await publicForm(client, link.token));
    await db.query(`insert into public.candidate_resume_files (organization_id, candidate_id, sha256, file_name, file_type, file_size, storage_path, status, resume_text)
      values ($1, $2, repeat('a',64), 'resume.pdf', 'application/pdf', 1, $3, 'ready', 'Private resume'),
      ($4, $5, repeat('a',64), 'keep.pdf', 'application/pdf', 1, $6, 'ready', 'Other organisation')`,
      [ORG, record.candidateId, `${ORG}/resume.pdf`, OTHER, other.candidateId, `${OTHER}/keep.pdf`]);
    await db.query("insert into public.recruitment_applications (organization_id, candidate_id, answers) values ($1, $2, '{\"name\":\"Remove Me\"}')", [ORG, record.candidateId]);
    const documentPath = `documents/${ORG}/uploaded.jpeg`;
    await db.query(`insert into public.recruitment_documents (organization_id, candidate_id, item, file_path, file_name)
      values ($1, $2, 'Pending document', 'pending', 'pending.jpeg'), ($1, $2, 'Uploaded document', $3, 'uploaded.jpeg')`,
      [ORG, record.candidateId, documentPath]);
    const deleted: string[] = [];
    let failStorage = true;
    Object.assign(client, { storage: { from: () => ({ async remove(paths: string[]) {
      if (failStorage) return { error: { message: "storage unavailable" } };
      deleted.push(...paths);
      return { error: null };
    } }) } });
    const removalDefinition = "select pg_get_functiondef('public.recruitment_remove_candidate(uuid,uuid,uuid,text,jsonb)'::regprocedure) as definition";
    const { rows: [{ definition }] } = await db.query<{ definition: string }>(removalDefinition);
    const reformatted = definition.replace(/\bbegin\s+select \* into person/i, "BEGIN\n\tSELECT * INTO person");
    assert.notEqual(reformatted, definition);
    await db.exec(reformatted);
    const archiveMigration = readFileSync("supabase/migrations/20261204000007_recruitment_archive_erasure.sql", "utf8");
    await db.exec(archiveMigration);
    await db.exec(archiveMigration);
    assert.deepEqual((await db.query(removalDefinition)).rows, [{ definition: reformatted }]);
    await assert.rejects(removeArchivedPersonData(client, OTHER, by, record.id, "Request received"), { status: 404 });
    await assert.rejects(removeArchivedPersonData(client, ORG, by, record.id, "Request received"), { status: 409 });
    await deleteRecord(client, ORG, ACTOR, record.id);
    assert.deepEqual(await matchingArchivedRecordIds(client, ORG, { blacklisted: "all" }), [record.id]);
    await assert.rejects(removePersonData(client, OTHER, by, record.candidateId, "Request received"), /Candidate not found/);
    await assert.rejects(removePersonData(client, ORG, by, record.candidateId, "Request received"), /unexpected location/);
    const fix = readFileSync("supabase/migrations/20261204000004_recruitment_removal_pending_documents.sql", "utf8");
    await db.exec(fix);
    await db.exec(fix);
    await db.query("update public.recruitment_documents set file_path = $1 where candidate_id = $2 and item = 'Uploaded document'", [`documents/${OTHER}/uploaded.jpeg`, record.candidateId]);
    await assert.rejects(removePersonData(client, ORG, by, record.candidateId, "Request received"), /unexpected location/);
    assert.deepEqual(deleted, []);
    await db.query("update public.recruitment_documents set file_path = $1 where candidate_id = $2 and item = 'Uploaded document'", [documentPath, record.candidateId]);
    await assert.rejects(removePersonData(client, ORG, by, record.candidateId, "Request received"), /Retry to finish/);
    await assert.rejects(restoreRecord(client, ORG, ACTOR, record.id), /Erasure has started/);
    await assert.rejects(getEnrichment(client, ORG, record.id), {
      status: 410, message: "This candidate is marked for data removal. Their source fields are unavailable.",
    });
    assert.equal(await publicForm(client, link.token), null);
    await assert.rejects(db.query("update public.candidates set blacklisted_at = null where id = $1", [record.candidateId]), /candidate_removal_blocks_contact/);
    assert.deepEqual((await db.query("select payload, consumed_at is not null as revoked from public.email_action_tokens")).rows, [{ payload: {}, revoked: true }]);
    assert.equal((await db.query("select id from public.candidate_resume_files where candidate_id = $1", [record.candidateId])).rows.length, 1);
    failStorage = false;
    assert.deepEqual(await removeArchivedPersonData(client, ORG, by, record.id, "Request received"), { records: 1 });
    assert.deepEqual(await removeArchivedPersonData(client, ORG, by, record.id, "Request received"), { records: 0 });
    assert.deepEqual(await matchingArchivedRecordIds(client, ORG, { blacklisted: "all" }), []);
    assert.deepEqual(deleted.sort(), [`${ORG}/resume.pdf`, documentPath].sort());
    assert.equal((await db.query("select id from candidate_actions where candidate_id = $1", [record.candidateId])).rows.length, 0);
    assert.deepEqual((await db.query("select full_name, email from public.candidates where id = $1", [record.candidateId])).rows, [{ full_name: "Removed on request", email: null }]);
    assert.deepEqual((await db.query("select alternate_phone,state,date_of_birth,current_ctc,certifications from candidates where id=$1",[record.candidateId])).rows,[{alternate_phone:null,state:null,date_of_birth:null,current_ctc:null,certifications:[]}]);
    assert.ok((await db.query<{legacy_notes:string|null}>("select legacy_notes from candidate_applications where candidate_id=$1",[record.candidateId])).rows.every(row=>row.legacy_notes===null));
    assert.equal((await db.query("select id from public.recruitment_applications where candidate_id = $1", [record.candidateId])).rows.length, 0);
    assert.equal((await db.query("select id from public.recruitment_documents where candidate_id = $1", [record.candidateId])).rows.length, 0);
    assert.equal((await db.query("select id from public.recruitment_handovers where offer_id = $1", [offer.id])).rows.length, 0);
    assert.equal((await db.query("select id from public.candidate_resume_files where candidate_id = $1", [other.candidateId])).rows.length, 1);
    assert.equal((await db.query("select id from public.recruitment_audit_log where action = 'removal'")).rows.length, 1);
    const fresh = await createRecord(client, ORG, ACTOR, profile);
    assert.equal(fresh.matchedExisting, false);
    assert.notEqual(fresh.record.candidateId, record.candidateId);
    assert.equal(fresh.record.status, "new");
    const storage = { createSignedUploadUrl: async (path: string) => ({ data: { path, token: "test", signedUrl: "https://example.test/resume" }, error: null }) } as ResumeStorage;
    const upload = await prepareResumeUploads(client, storage, ORG, { id: ACTOR, email: null }, {
      device: "HR", files: [{ index: 0, name: "resume.pdf", size: 1, sha256: "a".repeat(64) }],
    });
    assert.equal(upload.files[0].outcome, "upload");
  } finally {
    await db.close();
  }
});
