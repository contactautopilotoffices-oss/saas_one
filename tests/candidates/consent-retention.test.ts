import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { canActAtApprovalLevel, resolveCandidateAccess } from "../../backend/lib/candidates/access";
import { openLink, submitApplication } from "../../backend/lib/candidates/applications";
import { canContactCandidate, candidateConsent } from "../../backend/lib/candidates/candidate-consent";
import { filterRecords, parseFilters } from "../../backend/lib/candidates/filter-search";
import { hiringManagerView, recordHiringManagerDecision } from "../../backend/lib/candidates/hiring-manager";
import { createPosition } from "../../backend/lib/candidates/positions";
import { createRecord } from "../../backend/lib/candidates/records";
import { generateRetentionQueue, privacyQueue, reviewCandidatePrivacy, saveRetentionPolicy } from "../../backend/lib/candidates/retention";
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

it("quarantines unverified profiles, preserves opt-outs and flags inactive candidates for human review", async () => {
  const db = await freshDb();
  try {
    await db.exec("create role service_role");
    const client = pgliteSupabase(db);
    await db.query("insert into organizations (id) values ($1)", [orgId]);
    await db.query("insert into auth.users (id) values ($1)", [userId]);
    const added = await createRecord(client, orgId, userId, { fullName: "Legacy Profile", email:"legacy@example.test", candidateSource: "Referral" });
    await db.query("update candidates set created_at = '2026-01-01' where id = $1", [added.record.candidateId]);
    for (const migration of ["20261128000004_recruitment_followups", "20261128000005_recruitment_sourcing_reports", "20261128000006_recruitment_privacy"]) {
      await db.exec(readFileSync(`supabase/migrations/${migration}.sql`, "utf8"));
    }
    const visible = async () => (await filterRecords(client, orgId, parseFilters({}), 1, 20)).records.map(r => r.fullName);
    assert.deepEqual(await visible(), []);
    assert.equal(await canContactCandidate(client, orgId, added.record.candidateId), false);
    assert.equal((await privacyQueue(client, orgId, "consent", 1)).total, 1);
    await reviewCandidatePrivacy(client, orgId, head, { candidateId: added.record.candidateId, decision: "verify",
      basis: "Existing database", date: "2026-01-01", evidence: "Confirmed intake register reference 14." });
    assert.deepEqual(await visible(), ["Legacy Profile"]);
    assert.equal(await canContactCandidate(client, orgId, added.record.candidateId), true);

    const position = await createPosition(client, orgId, head, { title: "Designer" });
    const link = await openLink(client, orgId, position.id, userId);
    await submitApplication(client, link.token, { consent: true, answers: { full_name: "Active Candidate", email: "active@example.com",
      phone: "9876522222", city: "Mumbai", total_exp: "4", expected_salary: "75000", notice: "30" },
      resume: { name: "resume.pdf", type: "application/pdf", bytes: new Uint8Array([37, 80, 68, 70]) }, ip: null, userAgent: null },
      { async upload() { return { error: null }; } });
    const [active] = (await db.query<{ id: string }>("update candidates set created_at = '2026-01-01' where full_name = 'Active Candidate' returning id")).rows;
    assert.equal((await candidateConsent(client, orgId, active.id))?.consent_status, "verified");
    await db.query("insert into recruitment_requisitions (organization_id, position_id, raised_by, role_title, status) values ($1, $2, $3, 'Designer', 'approved')",
      [orgId, position.id, userId]);
    const [managerView] = await hiringManagerView(client, orgId, userId);
    const [managerCandidate] = managerView.candidates;
    assert.equal(managerCandidate.name, "Active Candidate");
    assert.equal(JSON.stringify(managerView).includes("active@example.com"), false);
    const review = { positionId: position.id, memberId: managerCandidate.memberId, expectedStage: managerCandidate.stage, decision: "feedback", note: "Review the portfolio with HR." };
    await assert.rejects(recordHiringManagerDecision(client, orgId, { id: orgId, name: "Other manager" }, review), { status: 404 });
    await recordHiringManagerDecision(client, orgId, head, review);
    await db.query("update candidate_position_members set stage_changed_at = '2026-01-01' where candidate_id = $1", [active.id]);
    await db.query("update candidate_applications set sourcing_date = '2026-01-01' where candidate_id = $1", [active.id]);
    await saveRetentionPolicy(client, orgId, head, { new: 30 });
    const now = new Date("2026-11-02T09:00:00+05:30");
    assert.equal(await generateRetentionQueue(client, orgId, now), 1);
    assert.equal(await generateRetentionQueue(client, orgId, now), 0);
    assert.equal((await privacyQueue(client, orgId, "retention", 1, "2026-11")).rows[0]?.id, added.record.candidateId);
    assert.equal((await candidateConsent(client, orgId, added.record.candidateId))?.consent_status, "verified", "flagging had no effect on the profile");
    await reviewCandidatePrivacy(client, orgId, head, { candidateId: added.record.candidateId, decision: "archive", month: "2026-11" });
    assert.deepEqual(await visible(), ["Active Candidate"]);
    assert.equal((await candidateConsent(client, orgId, added.record.candidateId))?.consent_status, "archived");

    await reviewCandidatePrivacy(client, orgId, head, { candidateId: active.id, decision: "do_not_contact" });
    await db.query("update candidates set blacklisted_at = null, blacklist_reason = null, do_not_contact_at = null where id = $1", [active.id]);
    assert.deepEqual(await visible(), []);
    assert.ok((await candidateConsent(client, orgId, active.id))?.do_not_contact_at);
    assert.equal(await canContactCandidate(client, orgId, active.id), false);
    await assert.rejects(reviewCandidatePrivacy(client, orgId, head, { candidateId: active.id, decision: "verify",
      basis: "Applied directly", date: "2026-01-01", evidence: "Cannot undo a permanent opt-out." }), { status: 409 });
  } finally {
    await db.close();
  }
});
