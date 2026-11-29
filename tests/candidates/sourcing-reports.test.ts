import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";

import { openLink, publicForm, submitApplication } from "../../backend/lib/candidates/applications";
import { linkPositionJd } from "../../backend/lib/candidates/jd-library";
import { generateMonthlyRecruitmentPack, getMonthlyRecruitmentPack, reviewMonthlyRecruitmentPack } from "../../backend/lib/candidates/monthly-recruitment";
import { addMembers, createPosition } from "../../backend/lib/candidates/positions";
import { createRecord } from "../../backend/lib/candidates/records";
import { runRecruitmentFollowups } from "../../backend/lib/candidates/recruitment-followups";
import { recruitmentReport } from "../../backend/lib/candidates/recruitment-report";
import { recruitmentWorkbook } from "../../backend/lib/candidates/recruitment-workbook";
import { saveRecruitmentConfig } from "../../backend/lib/candidates/requisitions";
import { positionSourcing, updatePositionSourcing } from "../../backend/lib/candidates/sourcing";
import { freshDb } from "./db-stub";
import { pgliteSupabase } from "./pglite-supabase";

const orgId = "10111111-1111-4111-8111-111111111111";
const recruiter = "20111111-1111-4111-8111-111111111111";
const head = "30111111-1111-4111-8111-111111111111";
const by = { id: recruiter, name: "Assigned Recruiter" };
const date = (day: string) => new Date(`2026-${day}T09:00:00+05:30`);

async function setup() {
  const db = await freshDb();
  await db.exec("create role service_role");
  for (const migration of ["20261128000004_recruitment_followups", "20261128000005_recruitment_sourcing_reports", "20261129000002_recruitment_configurable_sources"]) {
    await db.exec(readFileSync(`supabase/migrations/${migration}.sql`, "utf8"));
  }
  const client = pgliteSupabase(db);
  await db.query("insert into organizations (id) values ($1)", [orgId]);
  for (const [id, name, role] of [[recruiter, by.name, "hr"], [head, "HR Head", "hr_head"]]) {
    await db.query("insert into auth.users (id) values ($1)", [id]);
    await db.query("insert into public.users (id, full_name, email) values ($1, $2, $3)", [id, name, `${role}@example.com`]);
    await db.query("insert into organization_memberships (organization_id, user_id, role) values ($1, $2, $3)", [orgId, id, role]);
  }
  await saveRecruitmentConfig(client, orgId, { hrHead: { userId: head } });
  return { db, client };
}

it("requires the role search, tracks channel links and posted JD version, and chases only an overdue unpublished JD", async () => {
  const { db, client } = await setup();
  try {
    const jd = "Design illustrations and layout creative.";
    const position = await createPosition(client, orgId, by, { title: "Designer", department: "Marketing", location: "Mumbai", jdText: jd });
    const approval = date("11-21");
    await db.query("update candidate_positions set created_at = $1, recruiter_id = $2 where id = $3", [approval, recruiter, position.id]);
    await db.query(`insert into recruitment_requisitions (organization_id, position_id, role_title, status, decided_at)
      values ($1, $2, 'Designer', 'approved', $3)`, [orgId, position.id, approval]);
    const linked = await linkPositionJd(client, orgId, by, { ...position, jdText: jd }, { save: true });
    assert.equal(linked.jd?.version, 1);
    await assert.rejects(updatePositionSourcing(client, orgId, by, position.id, { action: "complete" }), { status: 409 });
    await assert.rejects(updatePositionSourcing(client, orgId, by, position.id, { action: "draft", channel: "job_portal", channelDetail: "LinkedIn" }), { status: 409 });
    await assert.rejects(updatePositionSourcing(client, orgId, by, position.id, { action: "record", channel: "job_portal", postText: jd, postedAt: approval.toISOString() }), { status: 409 });
    assert.equal((await db.query("select id from recruitment_application_links where position_id = $1", [position.id])).rows.length, 0);
    assert.equal((await db.query("select id from recruitment_job_postings where position_id = $1", [position.id])).rows.length, 0);
    await createRecord(client, orgId, recruiter, { fullName: "Database Match",email:"match@example.test", currentDesignation: "Designer", location: "Mumbai" });
    const search = await updatePositionSourcing(client, orgId, by, position.id, { action: "search" }, approval);
    assert.equal(search.matches?.records[0]?.fullName, "Database Match");
    assert.equal(search.sourcing?.matchCount, 1);
    assert.ok((await updatePositionSourcing(client, orgId, by, position.id, { action: "complete" }, approval)).sourcing?.completedAt);

    assert.equal((await positionSourcing(client, orgId, position.id, date("11-23"))).postingStatus, "due");
    assert.equal((await positionSourcing(client, orgId, position.id, date("11-24"))).postingStatus, "overdue");
    const messages: string[] = [];
    const deps = { appUrl: "https://app.test", async sendEmail(to: string, subject: string) { messages.push(`${to} ${subject}`); } };
    await runRecruitmentFollowups(client, orgId, deps, date("11-23"));
    assert.equal(messages.some(s => /JD posting overdue/.test(s)), false);
    await runRecruitmentFollowups(client, orgId, deps, date("11-24"));
    await runRecruitmentFollowups(client, orgId, deps, date("11-24"));
    assert.deepEqual(messages.filter(s => /JD posting overdue/.test(s)), ["hr@example.com JD posting overdue: Designer"]);

    const channel = { channel: "job_portal", channelDetail: "LinkedIn" };
    const draft = await updatePositionSourcing(client, orgId, by, position.id, { action: "draft", ...channel });
    assert.match(draft.postText ?? "", /Design illustrations/);
    const token = draft.applicationUrl?.split("/").pop();
    assert.ok(token);
    assert.notEqual(token, (await openLink(client, orgId, position.id, recruiter)).token);
    await submitApplication(client, token, {
      consent: true, answers: { full_name: "Portal Candidate", email: "portal@example.com", phone: "9876522222",
        city: "Mumbai", total_exp: "5", expected_salary: "85000", notice: "30" },
      resume: { name: "resume.pdf", type: "application/pdf", bytes: new Uint8Array([37, 80, 68, 70]) }, ip: null, userAgent: null,
    }, { async upload() { return { error: null }; } });
    assert.equal((await db.query<{ source: string }>("select source from recruitment_report_entries where position_id = $1", [position.id])).rows[0].source, "Job portal · LinkedIn");
    const record = { action: "record", ...channel, postedAt: date("11-25").toISOString(), postUrl: "https://example.test/job", postText: draft.postText };
    await assert.rejects(updatePositionSourcing(client, orgId, by, position.id, record, date("11-24")), { status: 400 });
    const posted = await updatePositionSourcing(client, orgId, by, position.id, record, date("11-25"));
    assert.equal(posted.sourcing?.postingStatus, "posted_late");
    assert.equal(posted.sourcing?.postings[0].jdVersion, 1);
    assert.equal((await updatePositionSourcing(client, orgId, by, position.id, record, date("11-26"))).sourcing?.postings.length, 1);
    await db.query("update candidate_positions set status = 'closed' where id = $1", [position.id]);
    assert.equal(await publicForm(client, token), null);
  } finally {
    await db.close();
  }
});

it("compares report cohorts across pages and publishes the monthly workbook only after HR Head review", async () => {
  const { db, client } = await setup();
  try {
    const design = await createPosition(client, orgId, by, { title: "Designer", department: "Marketing" });
    const ops = await createPosition(client, orgId, by, { title: "Coordinator", department: "Operations" });
    await db.query("update candidate_positions set created_at = $1, recruiter_id = $2 where organization_id = $3", [date("09-27"), recruiter, orgId]);
    const { rows: [request] } = await db.query<{ id: string }>(`insert into recruitment_requisitions (organization_id, position_id, role_title, status, submitted_at, decided_at)
      values ($1, $2, 'Designer', 'approved', $3, $4) returning id`, [orgId, design.id, date("09-24"), date("09-25")]);
    const intake = [
      { i: 0, p: design.id, source: "Referral", added: "10-02", response: "10-07", status: "joined", joined: "10-15" },
      { i: 1, p: design.id, source: "Referral", added: "10-03", response: "10-09", status: "dropped", joined: null },
      { i: 2, p: ops.id, source: "Job portal · LinkedIn", added: "10-04", response: null, status: "released", joined: null },
    ];
    for (const input of intake) {
      const { record } = await createRecord(client, orgId, recruiter, { fullName: `Candidate ${input.i}`, candidateSource: input.source });
      await addMembers(client, orgId, by, input.p, [record.id], input.i === 0);
      await db.query("update candidate_position_members set added_at = $1, stage_changed_at = $1 where application_id = $2", [date(input.added), record.id]);
      const { rows: [interview] } = await db.query<{ id: string }>(`insert into recruitment_interviews
        (id, organization_id, candidate_id, position_id, at, at_local, status) values
        (gen_random_uuid(), $1, $2, $3, $4, '2026-10-05T09:00', 'done') returning id`,
      [orgId, record.candidateId, input.p, date("10-05")]);
      await db.query("insert into recruitment_scorecards (organization_id, interview_id, panel_name, overall, submitted_at) values ($1, $2, 'Panel Member', 4, $3)",
        [orgId, interview.id, date("10-06")]);
      await db.query(`insert into recruitment_offers (organization_id, candidate_id, position_id, requisition_id, status, proposed_ctc, created_at, released_at, response_at, joined_at, updated_at, dropped_reason)
        values ($1, $2, $3, $4, $5, 400000, $6, $7, $8, $9, $10, $11)`,
      [orgId, record.candidateId, input.p, input.i < 2 ? request.id : null, input.status, date("09-30"), date("10-06"),
        input.response && date(input.response), input.joined && date(input.joined), date("10-15"), input.status === "dropped" ? "Accepted another role" : null]);
    }
    await db.query(`with people as (
      insert into candidates (organization_id, full_name) select $1, 'Sample ' || i from generate_series(1, 201) i returning id
    )
    insert into candidate_position_members (organization_id, position_id, candidate_id, added_at, stage_changed_at)
      select $1, $2, id, $3, $3 from people`, [orgId, ops.id, date("10-05")]);
    const report = await recruitmentReport(client, orgId, new Date("2026-10-01T00:00:00+05:30"), new Date("2026-11-01T00:00:00+05:30"));
    const m = report.metrics;
    assert.deepEqual(m.timeToFill, { days: 13, offers: 2 });
    assert.deepEqual(m.timeToHire, { days: 5.5, offers: 2 });
    assert.deepEqual(m.offerAcceptance, { released: 3, accepted: 2, declined: 0, waiting: 1, ratePct: 67 });
    assert.deepEqual(m.offerDrop, { accepted: 2, dropped: 1, ratePct: 50, reasons: [{ reason: "Accepted another role", count: 1 }] });
    assert.deepEqual(m.databaseReuse, { pipelines: 2, reused: 1, ratePct: 50 });
    assert.equal(m.feedbackTurnaround.byPanel[0].days, 1);
    assert.equal(m.sourceEffectiveness.find(s => s.source === "Not recorded")?.sourced, 201);
    assert.equal(m.sourceEffectiveness.find(s => s.source === "Referral")?.joined, 1);
    assert.equal(report.funnel[0].reached, 204);
    assert.equal(report.hires[0].joined, 1);
    const outcomes = (await recruitmentReport(client, orgId, date("10-12"), date("10-20"))).metrics;
    assert.equal(outcomes.sourceEffectiveness.find(s => s.source === "Referral")?.joined, 1, "a later hire still belongs to its intake source");
    assert.equal(outcomes.offerDrop.dropped, 1, "a drop is counted when it happens even if accepted earlier");

    assert.equal(await generateMonthlyRecruitmentPack(client, orgId, date("11-02")), true);
    assert.equal(await generateMonthlyRecruitmentPack(client, orgId, date("11-03")), false);
    assert.equal((await getMonthlyRecruitmentPack(client, orgId, recruiter, "2026-10")).pack, null);
    assert.equal((await getMonthlyRecruitmentPack(client, orgId, head, null)).pack?.month, "2026-10");
    await assert.rejects(reviewMonthlyRecruitmentPack(client, orgId, recruiter, "2026-10"), { status: 403 });
    await reviewMonthlyRecruitmentPack(client, orgId, head, "2026-10", date("11-02"));
    const reviewed = (await getMonthlyRecruitmentPack(client, orgId, recruiter, null)).pack;
    assert.ok(reviewed?.reviewedAt);
    const workbook = await recruitmentWorkbook(reviewed);
    assert.deepEqual([...workbook.slice(0, 4)], [80, 75, 3, 4], "creates an Excel workbook archive");
  } finally {
    await db.close();
  }
});
