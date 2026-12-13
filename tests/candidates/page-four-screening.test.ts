import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createRecord, getRecord } from "../../backend/lib/candidates/records";
import { addMembers, createPosition, listMembers, moveMember } from "../../backend/lib/candidates/positions";
import { completeScreeningReview, screeningReviews } from "../../backend/lib/candidates/screening-review";
import { screeningViews, saveChecklist } from "../../backend/lib/candidates/screening";
import { scheduleInterview, type InterviewDeps } from "../../backend/lib/candidates/interviews";
import { runRecruitmentFollowups } from "../../backend/lib/candidates/recruitment-followups";
import { recruitmentDashboard } from "../../backend/lib/candidates/recruitment-dashboard";
import { saveRecruitmentConfig } from "../../backend/lib/candidates/requisitions";
import { freshDb } from "./db-stub";
import { pgliteSupabase } from "./pglite-supabase";

it("warns about missing screening notes without blocking progress and preserves pay when saving a note", async () => {
  const db = await freshDb();
  const org = "11111111-1111-4111-8111-111111111111";
  const user = "22222222-2222-4222-8222-222222222222";
  const by = { id: user, name: "Recruiter" };
  const now = new Date("2026-11-25T09:00:00+05:30");
  try {
    await db.exec("create role service_role");
    await db.exec(readFileSync("supabase/migrations/20261128000004_recruitment_followups.sql", "utf8"));
    await db.query("insert into organizations(id) values ($1)", [org]);
    await db.query("insert into auth.users(id) values ($1)", [user]);
    await db.query("insert into users(id,full_name,email) values ($1,'Recruiter','recruiter@example.test')", [user]);
    await db.query("insert into organization_memberships(organization_id,user_id,role) values ($1,$2,'hr_head')", [org, user]);
    const client = pgliteSupabase(db);
    await saveRecruitmentConfig(client, org, { hrHead: { userId: user } });
    const position = await createPosition(client, org, by, { title: "Engineer" });
    await db.query("update candidate_positions set recruiter_id=$1,created_at='2026-11-20T00:00:00Z' where id=$2", [user, position.id]);
    const { record } = await createRecord(client, org, user, { fullName: "Candidate", currentInhand: 40000, expectedInhand: 50000, currentAnnualCtc: 600000, expectedAnnualCtc: 750000 });
    await addMembers(client, org, by, position.id, [record.id]);
    const [member] = await listMembers(client, org, position.id);
    await moveMember(client, org, by, position.id, member.id, "screening_pending", null);
    await db.query("update candidate_applications set created_at='2026-11-20T00:00:00Z' where id=$1", [record.id]);
    await db.query("update candidate_position_members set stage_changed_at='2026-11-20T00:00:00Z' where id=$1", [member.id]);
    await db.query("insert into recruitment_screenings(organization_id,candidate_id,position_id,member_id,status,answered_at) values ($1,$2,$3,$4,'answered',$5)", [org, record.candidateId, position.id, member.id, now]);
    const advanced = await moveMember(client, org, by, position.id, member.id, "l1_pending", null);
    assert.equal(advanced.stage, "l1_pending");
    assert.equal(advanced.screeningNoteMissing, true);
    assert.equal((await moveMember(client, org, by, position.id, member.id, "on_hold", "Waiting")).screeningNoteMissing, undefined);
    assert.equal((await moveMember(client, org, by, position.id, member.id, "l1_pending", null)).screeningNoteMissing, true);
    await moveMember(client, org, by, position.id, member.id, "screening_pending", "Resume screening");
    await db.query("update candidate_position_members set stage_changed_at='2026-11-20T00:00:00Z' where id=$1", [member.id]);
    assert.equal((await recruitmentDashboard(client, org, now)).today.waiting.length, 1);
    const interviewDeps: InterviewDeps = {
      appUrl: "https://app.test", now: () => now,
      async createMeeting() { assert.fail("An in-person interview does not need a video meeting"); },
      async people() { return []; },
      async sendWhatsApp() { assert.fail("No WhatsApp invite was requested"); },
      async sendEmail() { assert.fail("No email invite was requested"); },
    };
    const scheduled = await scheduleInterview(client, org, by, {
      applicationId: record.id, positionId: position.id, round: "L1", mode: "in_person", at: "2026-11-26T10:00",
    }, interviewDeps);
    assert.equal(scheduled.interview.round, "L1");
    assert.equal(scheduled.screeningNoteMissing, true);
    const subjects: string[] = [];
    const deps = { appUrl: "https://app.test", async sendEmail(_to: string, subject: string) { subjects.push(subject); } };
    await runRecruitmentFollowups(client, org, deps, now);
    assert.ok(subjects.some(s => s.startsWith("Screening overdue")), "an answer alone does not complete the recruiter's screening");
    await assert.rejects(completeScreeningReview(client, org, by, member.id, { note: " " }), { status: 400 });
    await assert.rejects(completeScreeningReview(client, user, by, member.id, { note: "Reviewed" }), { status: 404 });
    await completeScreeningReview(client, org, by, member.id, { note: "Reviewed the questionnaire and phone screening" });
    const review = (await screeningViews(client, org, record.candidateId)).views[0].review!;
    assert.equal(review.note, "Reviewed the questionnaire and phone screening");
    assert.equal(review.byName, "Recruiter");
    const saved = await getRecord(client, org, record.id);
    assert.deepEqual([saved.currentAnnualCtc, saved.expectedAnnualCtc, saved.currentInhand, saved.expectedInhand], [600000, 750000, 40000, 50000]);
    assert.equal((await screeningReviews(client, user)).size, 0);
    subjects.length = 0;
    await runRecruitmentFollowups(client, org, deps, new Date("2026-11-26T09:00:00+05:30"));
    assert.equal(subjects.some(s => s.startsWith("Screening overdue")), false);
    assert.equal((await recruitmentDashboard(client, org, now)).today.waiting.length, 0, "reviewed candidates leave the overdue screening list");
    assert.equal((await moveMember(client, org, by, position.id, member.id, "l1_pending", null)).screeningNoteMissing, undefined);
    const other = await createPosition(client, org, by, { title: "Another role" });
    await addMembers(client, org, by, other.id, [record.id]);
    const [otherMember] = await listMembers(client, org, other.id);
    assert.equal((await moveMember(client, org, by, other.id, otherMember.id, "l1_pending", null)).screeningNoteMissing, true);
    assert.equal((await moveMember(client, org, by, other.id, otherMember.id, "screening_reject", "Not suitable", "l1_pending")).screeningNoteMissing, undefined);
    const checklist = {version: 0, complete: true, items: [{id: "test", label: "Availability", asked: true, answer: "Monday"}]};
    await assert.rejects(saveChecklist(client, org, user, record.candidateId, position.id, checklist), {status: 409});
    await moveMember(client, org, by, other.id, otherMember.id, "screening_pending", "Resume");
    await saveChecklist(client, org, user, record.candidateId, other.id, checklist);
    await assert.rejects(saveChecklist(client, org, user, record.candidateId, other.id, checklist), {status: 409});
    const views = (await screeningViews(client, org, record.candidateId)).views;
    assert.deepEqual(views.find(v => v.positionId === other.id)?.checklist, checklist.items);
    assert.equal(views.find(v => v.positionId === position.id)?.checklist, null);
    assert.ok(views.find(v => v.positionId === other.id)?.completedAt);
    assert.equal((await moveMember(client, org, by, other.id, otherMember.id, "l1_pending", null)).screeningNoteMissing, undefined);
  } finally { await db.close(); }
});
