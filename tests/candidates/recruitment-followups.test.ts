import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";

import { addMembers, createPosition, moveMember } from "../../backend/lib/candidates/positions";
import { createRecord } from "../../backend/lib/candidates/records";
import { DEFAULT_OUTREACH } from "../../backend/lib/candidates/outreach-settings";
import { decisionFollowupSummary, organisationsWithRecruitmentFollowups, runRecruitmentFollowups } from "../../backend/lib/candidates/recruitment-followups";
import { loadRecruitmentConfig, saveDepartmentHeads, saveOutreachSettings, saveRecruitmentConfig } from "../../backend/lib/candidates/requisitions";
import { addWorkingDays, workingDaysBetween, workingHoursBetween } from "../../backend/lib/candidates/workdays";
import { freshDb } from "./db-stub";
import { completeScreeningReview } from "../../backend/lib/candidates/screening-review";
import { pgliteSupabase } from "./pglite-supabase";

const orgId = "11111111-1111-4111-8111-111111111111";
const ids = ["1", "2", "3", "4", "5"].map(n => `20000000-0000-4000-8000-00000000000${n}`);
const [recruiter, manager, hod, head, director] = ids;
const actor = { id: recruiter, name: "Recruiter" };
const date = (day: string) => new Date(`2026-${day}T09:00:00+05:30`);

it("counts Monday to Saturday in India, including a Sunday and a local midnight", () => {
  assert.equal(workingHoursBetween(date("11-21"), date("11-22")), 15);
  assert.equal(workingHoursBetween(date("11-21"), date("11-23")), 24);
  assert.equal(workingHoursBetween(date("11-21"), date("11-30")), 168);
  assert.equal(workingDaysBetween(date("11-21"), date("11-23")), 1);
  assert.equal(+addWorkingDays(date("11-21"), 1), +date("11-23"));
  assert.equal(workingDaysBetween(new Date("2026-11-27T18:29:00Z"), new Date("2026-11-27T18:30:00Z")), 1);
});

it("follows up with the right people once, retries delivery, and stops after the decision advances", async () => {
  const db = await freshDb();
  try {
    await db.exec("create role service_role");
    await db.exec(readFileSync("supabase/migrations/20261128000004_recruitment_followups.sql", "utf8"));
    assert.equal((await db.query<{ visible: boolean }>(
      "select has_table_privilege('authenticated', 'public.recruitment_followup_candidates', 'select') as visible",
    )).rows[0].visible, false);
    const client = pgliteSupabase(db);
    await db.query("insert into public.organizations (id) values ($1)", [orgId]);
    for (const [index, id] of ids.entries()) {
      await db.query("insert into auth.users (id) values ($1)", [id]);
      await db.query("insert into public.users (id, full_name, email) values ($1, $2, $3)", [id, `Person ${index}`, `person${index}@example.com`]);
      await db.query("insert into public.organization_memberships (user_id, organization_id, role) values ($1, $2, 'hr')", [id, orgId]);
    }
    await saveRecruitmentConfig(client, orgId, { hrHead: { userId: head }, director: { userId: director } });
    const { deadlines, ...legacySettings } = DEFAULT_OUTREACH;
    await saveOutreachSettings(client, orgId, { ...legacySettings, deadlines: { ...deadlines, screening: 4 } });
    await saveOutreachSettings(client, orgId, legacySettings);
    assert.equal((await loadRecruitmentConfig(client, orgId)).outreach.deadlines.screening, 4);
    await assert.rejects(saveOutreachSettings(client, orgId, { ...legacySettings, deadlines: { ...deadlines, feedback: 0 } }), { status: 400 });
    await saveOutreachSettings(client, orgId, DEFAULT_OUTREACH);
    await saveDepartmentHeads(client, orgId, { heads: [{ department: "Marketing", userId: hod }] });
    const position = await createPosition(client, orgId, actor, { title: "Designer", department: "Marketing" });
    await db.query("update public.candidate_positions set recruiter_id = $1, created_at = $2 where id = $3", [recruiter, "2026-09-01T00:00:00Z", position.id]);
    await db.query("insert into public.recruitment_requisitions (organization_id, role_title, status, position_id, raised_by) values ($1, 'Designer', 'approved', $2, $3)", [orgId, position.id, manager]);
    const add = async (fullName: string, stage: string) => {
      const { record } = await createRecord(client, orgId, recruiter, { fullName, role: "Designer" });
      await addMembers(client, orgId, actor, position.id, [record.id]);
      const [member] = (await db.query<{ id: string }>("select id from public.candidate_position_members where application_id = $1", [record.id])).rows;
      if (stage !== "sourced") {
        await db.query("update candidate_position_members set stage='screening_pending' where id=$1",[member.id]);
        await completeScreeningReview(client, orgId, actor, member.id, { note: "Screened for manager review", currentAnnualCtc: null, expectedAnnualCtc: null });
        await moveMember(client, orgId, actor, position.id, member.id, stage, null);
      }
      await db.query("update public.candidate_position_members set stage_changed_at = $1 where id = $2", [date("11-21"), member.id]);
      await db.query("update public.candidate_applications set created_at = $1 where id = $2", [date("11-21"), record.id]);
      return { member, record };
    };
    await add("Waiting Candidate", "sourced");
    const { member, record } = await add("Shortlist <Candidate>", "l1_pending");
    const removed = await add("Removed Candidate", "sourced");
    await db.query("update public.candidates set removed_at = now(), blacklisted_at = now() where id = $1", [removed.record.candidateId]);

    const messages: { to: string; subject: string; html: string }[] = [];
    let fail = true;
    const deps = { appUrl: "https://app.test", async sendEmail(to: string, subject: string, html: string) {
      if (fail) { fail = false; throw new Error("mock email outage"); }
      messages.push({ to, subject, html });
    } };
    const only = { positionId: position.id, memberId: member.id };
    const run = (day: string) => runRecruitmentFollowups(client, orgId, deps, date(day));
    assert.deepEqual(await organisationsWithRecruitmentFollowups(client), [orgId]);
    assert.equal(await runRecruitmentFollowups(client, orgId, deps, date("11-21"), only), 0);
    const retries = await Promise.all([
      runRecruitmentFollowups(client, orgId, deps, date("11-21"), only),
      runRecruitmentFollowups(client, orgId, deps, date("11-21"), only),
    ]);
    assert.equal(retries[0] + retries[1], 1);
    assert.equal(messages[0].to, "person1@example.com");
    assert.match(messages[0].html, /Shortlist &lt;Candidate&gt;/);
    assert.match(messages[0].html, /\/api\/recruitment\/followups\//);
    assert.match((await decisionFollowupSummary(client, orgId, member.id, manager))?.title ?? "", /Shortlist <Candidate>/);
    assert.equal(await decisionFollowupSummary(client, orgId, member.id, director), null, "an unrelated active employee cannot read the profile");
    assert.equal(await runRecruitmentFollowups(client, orgId, deps, date("11-21"), only), 0);
    assert.equal(await run("11-22"), 0);
    await run("11-23");
    assert.equal(messages.some(m => /Screening overdue/.test(m.subject)), false);
    assert.equal(messages.filter(m => /45 working days/.test(m.subject) && m.to === "person4@example.com").length, 1);
    await run("11-24");
    await run("11-24");
    assert.equal(messages.filter(m => /Screening overdue/.test(m.subject) && m.to === "person0@example.com").length, 1);
    assert.equal(messages.filter(m => /Weekly recruitment/.test(m.subject) && m.to === "person3@example.com").length, 1);
    await run("11-25");
    await run("11-26");
    assert.equal(messages.filter(m => /Escalation · Shortlist/.test(m.subject) && m.to === "person2@example.com").length, 1);
    assert.equal(messages.filter(m => /Screening overdue/.test(m.subject) && m.to === "person3@example.com").length, 1);
    assert.equal(messages.some(m => /Removed Candidate/.test(m.html)), false);

    const interview = "33333333-3333-4333-8333-333333333333";
    await db.query(`insert into public.recruitment_interviews (id, organization_id, position_id, candidate_id, round, status, at, at_local, status_at, interviewer_ids)
      values ($1, $2, $3, $4, 'Final interview', 'done', $5, '2026-11-26T09:00', $5, array[$6]::uuid[])`,
    [interview, orgId, position.id, record.candidateId, date("11-26"), manager]);
    await moveMember(client, orgId, actor, position.id, member.id, "final_select", null);
    await db.query("update public.candidate_position_members set stage_changed_at = $1 where id = $2", [date("11-26"), member.id]);
    assert.equal(await runRecruitmentFollowups(client, orgId, deps, date("11-26"), only), 0);
    await db.query("insert into public.recruitment_scorecards (organization_id, interview_id, panel_user_id, overall, submitted_at) values ($1, $2, $3, 4, $4)",
      [orgId, interview, manager, date("11-26")]);
    assert.equal(await runRecruitmentFollowups(client, orgId, deps, date("11-26"), only), 1);
    assert.match(messages.at(-1)?.html ?? "", /Final interview · 1 scorecard\(s\) · 4\/5/);
    assert.equal(messages.at(-1)?.to, "person1@example.com");
    await db.query("insert into public.recruitment_offers (organization_id, candidate_id, position_id, proposed_ctc) values ($1, $2, $3, 400000)",
      [orgId, record.candidateId, position.id]);
    assert.equal(await decisionFollowupSummary(client, orgId, member.id, manager), null, "the decision closed when the offer started");
    await run("11-27");
    assert.equal(messages.filter(m => /Final selection decision/.test(m.subject)).length, 1);
  } finally {
    await db.close();
  }
});
