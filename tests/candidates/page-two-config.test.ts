import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";

import { DEFAULT_OUTREACH, toOutreachSettings, validateOutreachSettings } from "../../backend/lib/candidates/outreach-settings";
import { createPosition } from "../../backend/lib/candidates/positions";
import { runRequisitionReminders, type NotifyDeps } from "../../backend/lib/candidates/requisition-notify";
import { loadRecruitmentConfig, saveOutreachSettings, saveRecruitmentConfig, waitingRequisitions } from "../../backend/lib/candidates/requisitions";
import { listResumeFiles, parseResumeQuery, updateResumeMetadata } from "../../backend/lib/candidates/resumes";
import { positionSourcing, updatePositionSourcing } from "../../backend/lib/candidates/sourcing";
import { addWorkingDays, indiaDay, workingDaysBetween, workingHoursBetween } from "../../backend/lib/candidates/workdays";
import { freshDb } from "./db-stub";
import { pgliteSupabase } from "./pglite-supabase";

const org = "11111111-1111-4111-8111-111111111111";
const head = "22222222-2222-4222-8222-222222222222";
const manager = "33333333-3333-4333-8333-333333333333";
const by = { id: head, name: "HR Head" };
const at = (day: string, time = "09:00") => new Date(`2026-11-${day}T${time}:00+05:30`);

it("excludes company holidays once, including partial days, Sundays, and consecutive non-working dates", () => {
  const holidays = ["2026-11-21", "2026-11-22", "2026-11-23", "2026-11-23"];
  assert.equal(indiaDay(addWorkingDays(at("20"), 1, holidays)), "2026-11-24");
  assert.equal(indiaDay(addWorkingDays(at("24"), -1, holidays)), "2026-11-20");
  assert.equal(workingHoursBetween(at("20", "12:00"), at("24", "12:00"), holidays), 24);
  assert.equal(workingDaysBetween(at("20"), at("24"), holidays), 1);
  assert.equal(workingHoursBetween(at("23", "12:00"), at("24", "12:00"), holidays), 12);
  assert.equal(workingHoursBetween(at("24"), at("20"), holidays), 0);
  assert.equal(workingHoursBetween(at("20"), at("30"), []), workingHoursBetween(at("20"), at("30")));
});

it("validates HR categories, actual holiday dates and reminder ordering without losing legacy defaults", () => {
  const legacy = { ...DEFAULT_OUTREACH } as Record<string, unknown>;
  for (const key of ["sources", "postingChannels", "holidays", "requisitionTiming"]) delete legacy[key];
  assert.deepEqual(toOutreachSettings(legacy), DEFAULT_OUTREACH);
  assert.throws(() => validateOutreachSettings({ ...DEFAULT_OUTREACH, holidays: ["2026-02-30"] }));
  assert.throws(() => validateOutreachSettings({ ...DEFAULT_OUTREACH, sources: { referral: "Referral", duplicate: " referral " } }));
  assert.throws(() => validateOutreachSettings({ ...DEFAULT_OUTREACH, postingChannels: {} }));
  assert.throws(() => validateOutreachSettings({ ...DEFAULT_OUTREACH, requisitionTiming: { ...DEFAULT_OUTREACH.requisitionTiming, secondReminderHours: 12 } }));
  assert.deepEqual(validateOutreachSettings({ ...DEFAULT_OUTREACH, holidays: ["2026-11-23", "2026-11-23"] }).holidays, ["2026-11-23"]);
});

async function setup() {
  const db = await freshDb();
  await db.exec("create role service_role");
  for (const file of ["20261128000004_recruitment_followups", "20261128000005_recruitment_sourcing_reports", "20261129000002_recruitment_configurable_sources"]) {
    await db.exec(readFileSync(`supabase/migrations/${file}.sql`, "utf8"));
  }
  await db.query("insert into organizations(id) values ($1)", [org]);
  for (const [id, role] of [[head, "hr_head"], [manager, "manager"]]) {
    await db.query("insert into auth.users(id) values ($1)", [id]);
    await db.query("insert into users(id, full_name, email) values ($1, $2, $3)", [id, role, `${role}@example.test`]);
    await db.query("insert into organization_memberships(organization_id,user_id,role) values ($1,$2,$3)", [org, id, role]);
  }
  const client = pgliteSupabase(db);
  await saveRecruitmentConfig(client, org, { hrHead: { userId: head } });
  return { db, client };
}

it("uses configured channels and resume sources, preserves historical labels, and keeps settings on an older client's save", async () => {
  const { db, client } = await setup();
  try {
    const settings = { ...DEFAULT_OUTREACH, sources: { alumni: "Alumni network" }, postingChannels: { campus: "Campus placement" }, holidays: ["2026-11-23"] };
    await saveOutreachSettings(client, org, settings, by);
    const position = await createPosition(client, org, by, { title: "Engineer" });
    await updatePositionSourcing(client, org, by, position.id, { action: "search" });
    const draft = await updatePositionSourcing(client, org, by, position.id, { action: "draft", channel: "campus" });
    assert.ok(draft.applicationUrl);
    await updatePositionSourcing(client, org, by, position.id, { action: "record", channel: "campus", postedAt: at("24").toISOString(), postText: draft.postText }, at("25"));
    await assert.rejects(updatePositionSourcing(client, org, by, position.id, { action: "draft", channel: "unconfigured" }), { status: 400 });
    const { rows: [file] } = await db.query<{ id: string }>(`insert into candidate_resume_files
      (organization_id,sha256,file_name,file_type,file_size,storage_path,status)
      values ($1,repeat('a',64),'cv.pdf','application/pdf',1,'test/cv.pdf','ready') returning id`, [org]);
    await updateResumeMetadata(client, org, file.id, { source: { kind: "alumni", name: null }, sourcedRole: "Engineer" });
    const files = await listResumeFiles(client, org, parseResumeQuery(new URLSearchParams({ source: "alumni" })));
    assert.equal(files.files[0].sourceName, "Alumni network");
    await assert.rejects(updateResumeMetadata(client, org, file.id, { source: { kind: "unconfigured", name: null }, sourcedRole: null }), { status: 400 });
    await saveOutreachSettings(client, org, { ...settings, postingChannels: { careers: "Careers" } }, by);
    assert.equal((await positionSourcing(client, org, position.id)).postings[0].channelLabel, "Campus placement");
    const old = { ...DEFAULT_OUTREACH } as Record<string, unknown>;
    for (const key of ["sources", "postingChannels", "holidays", "requisitionTiming"]) delete old[key];
    await saveOutreachSettings(client, org, old, by);
    const saved = (await loadRecruitmentConfig(client, org)).outreach;
    assert.deepEqual(saved.sources, settings.sources);
    assert.deepEqual(saved.holidays, settings.holidays);
    await saveOutreachSettings(client, org, { ...saved, sources: { own: "Our own search" } }, by);
    await updateResumeMetadata(client, org, file.id, { source: { kind: "alumni", name: null }, sourcedRole: "Senior Engineer" });
    const historical = await listResumeFiles(client, org, parseResumeQuery(new URLSearchParams({ source: "alumni" })));
    assert.equal(historical.files[0].sourceName, "Alumni network");
  } finally { await db.close(); }
});

it("runs approval reminders at HR's configured thresholds, freezes the holiday clock, and deduplicates changed timings", async () => {
  const { db, client } = await setup();
  try {
    const settings = { ...DEFAULT_OUTREACH, holidays: ["2026-11-23"], requisitionTiming: {
      ...DEFAULT_OUTREACH.requisitionTiming, firstReminderHours: 20, secondReminderHours: 30, escalationHours: 40,
    } };
    await saveOutreachSettings(client, org, settings, by);
    await db.query(`insert into recruitment_requisitions(organization_id,role_title,status,current_level,current_approver_id,raised_by,level_entered_at,submitted_at)
      values ($1,'Engineer','submitted','hr_head',$2,$3,$4,$4)`, [org, head, manager, at("21")]);
    const remindersTo: string[] = [];
    const deps: NotifyDeps = {
      appUrl: "https://app.test", async sendEmail(to, subject) { if (subject.startsWith("Reminder:")) remindersTo.push(to); },
      async sendWhatsApp() {}, async decisionLink() { return null; }, async matrixRecipients() { return { emails: [], users: [] }; },
    };
    assert.equal((await waitingRequisitions(client, org, at("24")))[0].hoursAtLevel, 24);
    assert.equal((await runRequisitionReminders(client, org, deps, at("23"))).reminders, 0);
    assert.equal((await runRequisitionReminders(client, org, deps, at("24"))).reminders, 1);
    assert.equal((await runRequisitionReminders(client, org, deps, at("24"))).reminders, 0);
    await saveOutreachSettings(client, org, { ...settings, requisitionTiming: { ...settings.requisitionTiming, firstReminderHours: 18 } }, by);
    assert.equal((await runRequisitionReminders(client, org, deps, at("24"))).reminders, 0);
    assert.equal((await runRequisitionReminders(client, org, deps, at("24", "15:00"))).reminders, 1);
    assert.deepEqual(remindersTo.sort(), ["hr_head@example.test", "hr_head@example.test", "manager@example.test", "manager@example.test"]);
  } finally { await db.close(); }
});
