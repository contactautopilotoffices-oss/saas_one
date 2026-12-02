import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { canActAtApprovalLevel, resolveCandidateAccess } from "../../backend/lib/candidates/access";
import { openLink, submitApplication } from "../../backend/lib/candidates/applications";
import { canContactCandidate, candidateConsent, canUseCandidate, eligibleCandidateIds } from "../../backend/lib/candidates/candidate-consent";
import { filterRecords, parseFilters } from "../../backend/lib/candidates/filter-search";
import { hiringManagerView, recordHiringManagerDecision } from "../../backend/lib/candidates/hiring-manager";
import { createPosition } from "../../backend/lib/candidates/positions";
import { createRecord, listRecords } from "../../backend/lib/candidates/records";
import { freshDb } from "./db-stub";
import { pgliteSupabase } from "./pglite-supabase";

const orgId = "10000000-0000-4000-8000-000000000000";
const userId = "20000000-0000-4000-8000-000000000000";
const head = { id: userId, name: "HR Head" };

it("separates recruitment operations, approvals, reporting and administration", () => {
  const roles = (role: string) => ({ isMasterAdmin: false, orgRoles: [role] });
  assert.equal(resolveCandidateAccess(roles("director")), false);
  assert.equal(resolveCandidateAccess(roles("director"), "reports"), true);
  assert.equal(resolveCandidateAccess(roles("tech"), "audit"), true);
  assert.equal(resolveCandidateAccess(roles("tech"), "hr"), false);
  assert.equal(canActAtApprovalLevel(roles("recruiter"), "hr_head"), false);
  assert.equal(resolveCandidateAccess(roles("tech"), "reports"), false);
  assert.equal(canActAtApprovalLevel(roles("tech"), "director"), false);
  assert.equal(canActAtApprovalLevel(roles("tech"), "hr_head"), false);
  assert.equal(canActAtApprovalLevel(roles("director"), "director"), true);
  assert.equal(canActAtApprovalLevel(roles("hr_head"), "hr_head"), true);
  assert.equal(resolveCandidateAccess(roles("hr_head"), "privacy_review"), true);
  assert.equal(resolveCandidateAccess(roles("hr"), "privacy_review"), false);
});

it("keeps existing and new profiles searchable without consent review and preserves contact restrictions", async () => {
  const db = await freshDb({identity:false});
  try {
    await db.exec("create role service_role");
    const client = pgliteSupabase(db);
    await db.query("insert into organizations (id) values ($1), ($2)", [orgId, userId]);
    await db.query("insert into auth.users (id) values ($1)", [userId]);
    for (const migration of ["20261128000004_recruitment_followups", "20261128000005_recruitment_sourcing_reports", "20261128000006_recruitment_privacy"]) {
      await db.exec(readFileSync(`supabase/migrations/${migration}.sql`, "utf8"));
    }
    await db.exec(readFileSync('supabase/migrations/20261129000012_candidate_identity.sql','utf8'));
    const added = await createRecord(client, orgId, userId, { fullName: "Legacy Profile", email:"legacy@example.test", candidateSource: "Referral" });
    const visible = async () => (await filterRecords(client, orgId, parseFilters({}), 1, 20)).records.map(r => r.fullName).sort();
    assert.deepEqual(await visible(), [], "reproduces the previous consent gate");
    const migration = readFileSync('supabase/migrations/20261129000011_remove_candidate_consent_review.sql', 'utf8');
    await db.exec(migration);
    await db.exec(migration);
    await db.exec("alter table recruitment_applications add column response_key uuid");
    const applicationMigration = readFileSync("supabase/migrations/20261201000001_recruitment_application_responses.sql", "utf8");
    await db.exec(applicationMigration);
    await db.exec(readFileSync("supabase/migrations/20261201000006_recruitment_application_resumes.sql", "utf8"));
    assert.deepEqual(await visible(), ["Legacy Profile"]);
    assert.equal((await listRecords(client, orgId, {})).total, 1);
    assert.equal((await candidateConsent(client, orgId, added.record.candidateId))?.consent_status, "pending", "does not invent consent evidence");
    assert.equal(await canContactCandidate(client, orgId, added.record.candidateId), true);
    const fresh = await createRecord(client, orgId, userId, { fullName: "New Profile", email: "new@example.test" });
    await db.query("update candidates set consent_status = 'archived' where id = $1", [added.record.candidateId]);
    assert.deepEqual(await visible(), ["Legacy Profile", "New Profile"], "old review status no longer hides existing records");
    const other = await createRecord(client, userId, userId, { fullName: "Other organization", email: "other@example.test" });
    assert.deepEqual([...await eligibleCandidateIds(client, orgId, [added.record.candidateId, fresh.record.candidateId, other.record.candidateId])].sort(), [added.record.candidateId, fresh.record.candidateId].sort());

    const position = await createPosition(client, orgId, head, { title: "Designer" });
    const link = await openLink(client, orgId, position.id, userId);
    const submission = await submitApplication(client, link.token, { consent: true, answers: { full_name: "Active Candidate", email: "active@example.com",
      phone: "9876522222", city: "Mumbai", total_exp: "4", expected_salary: "75000", notice: "30" },
      resume: { name: "resume.pdf", type: "application/pdf", bytes: new Uint8Array([37, 80, 68, 70]) }, ip: null, userAgent: null },
      { async upload() { return { error: null }; } });
    await db.exec(applicationMigration);
    const saved = await db.query("select response_key, answers->>'full_name' as name from recruitment_applications where id=$1", [submission.applicationId]);
    assert.deepEqual(saved.rows, [{ response_key: submission.responseKey, name: "Active Candidate" }]);
    const [active] = (await db.query<{ id: string }>("select id from candidates where full_name = 'Active Candidate'")).rows;
    await db.query("update candidates set consent_status = 'pending', consent_at = null, consent_basis = null where id = $1", [active.id]);
    await db.query("insert into recruitment_requisitions (organization_id, position_id, raised_by, role_title, status) values ($1, $2, $3, 'Designer', 'approved')",
      [orgId, position.id, userId]);
    const [managerView] = await hiringManagerView(client, orgId, userId);
    const [managerCandidate] = managerView.candidates;
    assert.equal(managerCandidate.name, "Active Candidate", "pending profiles are available to the hiring workflow");
    assert.equal(JSON.stringify(managerView).includes("active@example.com"), false);
    const review = { positionId: position.id, memberId: managerCandidate.memberId, expectedStage: managerCandidate.stage, decision: "feedback", note: "Review the portfolio with HR." };
    await assert.rejects(recordHiringManagerDecision(client, orgId, { id: orgId, name: "Other manager" }, review), { status: 404 });
    await recordHiringManagerDecision(client, orgId, head, review);
    assert.ok((await db.query<{ id: string }>('select id from recruitment_followup_candidates')).rows.some(r => r.id === managerCandidate.memberId));

    await db.query("update candidates set blacklisted_at = now(), blacklist_reason = 'asked_not_to_contact' where id = $1", [active.id]);
    await db.query("update candidates set blacklisted_at = null, blacklist_reason = null, do_not_contact_at = null where id = $1", [active.id]);
    assert.ok((await candidateConsent(client, orgId, active.id))?.do_not_contact_at);
    assert.equal(await canContactCandidate(client, orgId, active.id), false);
    await db.query("update candidates set removed_at = now() where id = $1", [fresh.record.candidateId]);
    assert.equal(canUseCandidate(await candidateConsent(client, orgId, fresh.record.candidateId)), false);
    assert.deepEqual(await visible(), ["Legacy Profile"]);
    assert.deepEqual([...await eligibleCandidateIds(client, orgId, [added.record.candidateId, fresh.record.candidateId, active.id])], [added.record.candidateId]);
    assert.equal((await listRecords(client, orgId, {})).total, 1);
    assert.equal((await db.query<{ name: string | null }>("select to_regprocedure('public.recruitment_review_privacy(uuid,uuid,uuid,text,text,text,timestamptz,text,date)')::text as name")).rows[0].name, null);
  } finally {
    await db.close();
  }
});
