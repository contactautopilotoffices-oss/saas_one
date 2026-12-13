import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { DEFAULT_OUTREACH, validateOutreachSettings } from "../../backend/lib/candidates/outreach-settings";
import { organisationsWithFlow } from "../../backend/lib/candidates/hiring";
import type { JsonCaller } from "../../backend/lib/candidates/models";
import { draftFromPosition } from "../../backend/lib/candidates/position-draft";
import { generateRequisitionJd } from "../../backend/lib/candidates/requisition-jd";
import { createPosition, updatePosition } from "../../backend/lib/candidates/positions";
import { checkHeadcountPlan, createRequisition, decideRequisition, getRequisition, loadRecruitmentConfig, openRequisitionPosition, saveOutreachSettings, saveRecruitmentConfig } from "../../backend/lib/candidates/requisitions";
import { runRequisitionReminders, type NotifyDeps } from "../../backend/lib/candidates/requisition-notify";
import { freshDb } from "./db-stub";
import { pgliteSupabase } from "./pglite-supabase";

const org = "11111111-1111-4111-8111-111111111111";
const manager = "22222222-2222-4222-8222-222222222222";
const head = "33333333-3333-4333-8333-333333333333";
const director = "44444444-4444-4444-8444-444444444444";
const by = (id: string) => ({ id, name: id === head ? "HR Head" : id === director ? "Director" : "Manager" });
const at = (day: string) => new Date(`2026-11-${day}T09:00:00+05:30`);
const form = { roleTitle: "Engineer", department: "Operations", location: "Mumbai", positions: 1,
  budgetMaxCtc: 500000, justification: "New site", requestedInPlan: true, internalMobility: false, submit: true };
const migration = readFileSync("supabase/migrations/20261129000003_recruitment_approval_gates.sql", "utf8");

async function createManagerApprovedRequest(...args: Parameters<typeof createRequisition>) {
  const request = await createRequisition(...args);
  assert.equal(request.currentApproverId, director);
  return decideRequisition(args[0], org, by(director), request.id, { decision: "approve" }, args[4]);
}

async function setup() {
  const db = await freshDb();
  await db.exec("create role service_role");
  await db.exec(migration);
  await db.exec(migration);
  await db.query("insert into organizations(id) values ($1)", [org]);
  for (const [id, role] of [[manager, "manager"], [head, "hr_head"], [director, "director"]]) {
    await db.query("insert into auth.users(id) values ($1)", [id]);
    await db.query("insert into users(id, full_name, email) values ($1,$2,$3)", [id, role, `${role}@example.test`]);
    await db.query("insert into organization_memberships(organization_id,user_id,role) values ($1,$2,$3)", [org, id, role]);
  }
  await db.exec("create table employee_profiles(organization_id uuid, user_id uuid, reporting_manager_id uuid, is_active boolean default true)");
  await db.query("insert into employee_profiles values ($1,$2,$3,true)", [org, manager, director]);
  const client = pgliteSupabase(db);
  await saveRecruitmentConfig(client, org, { hrHead: { userId: head }, director: { userId: director } });
  return { db, client };
}

it("keeps the manual plan default and refuses activation without plan data", async () => {
  assert.equal(DEFAULT_OUTREACH.headcountPlan.enabled, false);
  assert.throws(() => validateOutreachSettings({ ...DEFAULT_OUTREACH, headcountPlan: { enabled: true, entries: [], activatedAt: null } }));
  const { db, client } = await setup();
  try {
    const request = await createManagerApprovedRequest(client, org, by(manager), form, { now: () => at("20") });
    assert.equal(await checkHeadcountPlan(client, org, request.id), null);
    await decideRequisition(client, org, by(head), request.id, { decision: "approve", inPlan: true }, { now: () => at("20") });
    assert.ok((await getRequisition(client, org, request.id)).requisition.positionId);
    assert.equal((await loadRecruitmentConfig(client, org)).outreach.headcountPlan.enabled, false);
    await db.query("insert into recruitment_interviews(organization_id,candidate_id,at,at_local,status) select $1,id,$2,'2026-11-01T09:00','scheduled' from candidates limit 1", [org, at("01")]);
    assert.ok(Array.isArray(await organisationsWithFlow(client, at("25"))));
  } finally { await db.close(); }
});

it("uses the enabled plan, rechecks stale capacity atomically, and routes extra openings to the Director", async () => {
  const { db, client } = await setup();
  try {
    await saveOutreachSettings(client, org, { ...DEFAULT_OUTREACH, headcountPlan: { enabled: true, activatedAt: null,
      entries: [{ role: "Engineer", department: "Operations", location: "Mumbai", openings: 1 }] } }, by(head));
    await db.query("update organization_settings set recruitment_config = jsonb_set(recruitment_config, '{outreach,headcountPlan,activatedAt}', '\"2026-11-01T00:00:00Z\"') where organization_id = $1", [org]);
    const a = await createManagerApprovedRequest(client, org, by(manager), { ...form, requestedInPlan: null }, { now: () => at("20") });
    const b = await createManagerApprovedRequest(client, org, by(manager), form, { now: () => at("20") });
    assert.equal(a.requestedInPlan, true);
    assert.equal((await checkHeadcountPlan(client, org, b.id))?.inPlan, true);
    const approved = await decideRequisition(client, org, by(head), a.id, { decision: "approve", inPlan: false }, { now: () => at("20") });
    assert.equal(approved.inPlan, true, "the configured plan supplies the decision, not the checkbox");
    await assert.rejects(db.query("update recruitment_requisitions set status='approved', current_level=null, in_plan=true where id=$1", [b.id]), /no remaining openings/);
    assert.equal((await getRequisition(client, org, b.id)).requisition.status, "submitted");
    const reviewed = await decideRequisition(client, org, by(head), b.id, { decision: "approve", inPlan: true }, { now: () => at("20") });
    assert.equal(reviewed.currentLevel, "director");
    assert.equal(reviewed.inPlan, false);
    const extra = await decideRequisition(client, org, by(director), b.id, { decision: "approve" }, { now: () => at("20") });
    assert.equal(extra.status, "approved");
    assert.equal(extra.inPlan, false);
    assert.ok(extra.positionId);
  } finally { await db.close(); }
});

it("blocks direct, cross-scope and duplicate position creation while allowing recovery of the approved position", async () => {
  const { db, client } = await setup();
  try {
    await assert.rejects(createPosition(client, org, by(head), { title: "Unapproved" }), { status: 409 });
    const request = await createManagerApprovedRequest(client, org, by(manager), form, { now: () => at("20") });
    await assert.rejects(openRequisitionPosition(client, org, by(head), request.id), { status: 409 });
    const approved = await decideRequisition(client, org, by(head), request.id, { decision: "approve", inPlan: true }, { now: () => at("20") });
    assert.ok(approved.positionId);
    const original = await openRequisitionPosition(client, org, by(head), request.id);
    await assert.rejects(updatePosition(client, org, original.id, { openings: 2 }, by(head)), { status: 409 });
    await assert.rejects(updatePosition(client, org, original.id, { title: "Different role" }, by(head)), { status: 409 });
    await db.query("update recruitment_requisitions set position_id=null where id=$1", [request.id]);
    const recovered = await openRequisitionPosition(client, org, by(head), request.id);
    assert.equal(recovered.id, original.id);
    assert.equal((await db.query("select id from candidate_positions where requisition_id=$1", [request.id])).rows.length, 1);
    await assert.rejects(db.query("insert into candidate_positions(organization_id,title,requisition_id) values ($1,'Different role',$2)", [org, request.id]), /within the role/);
  } finally { await db.close(); }
});

it("reads an attached JD at approval and keeps the requested scope and criteria", async () => {
  const { db, client } = await setup();
  try {
    const jd = "Senior Designer, Creative, Delhi. Four openings. Contract, grade M2. Requires 5 to 8 years of experience. Figma and usability testing.";
    const readCalls: string[] = [];
    const jdCaller: JsonCaller = async call => {
      assert.ok(call.user.includes(jd));
      readCalls.push(call.label);
      return { model: "fixture", text: JSON.stringify(call.label === "position details" ? {
        title: "Senior Designer", department: "Creative", designation: "M2", openings: 4,
        employment_type: "contract", education: "MBA", tools: ["Figma"], summary: "Runs usability testing.",
        experience_min_months: 60, experience_max_months: 96, experience_evidence: "5 to 8 years of experience",
        budget_min_inhand: 50000, budget_max_inhand: 65000,
      } : {
        summary: "Design work", must: { locations: ["Delhi"], skill_groups: [["Usability", "Research"]], max_notice_days: 30 },
        prefer: { roles: ["Senior Designer"], locations: ["Delhi"], min_relevant_exp_months: 60, max_expected_inhand: 65000 },
        keywords: ["Prototyping"],
      }) };
    };
    const request = await createManagerApprovedRequest(client, org, by(manager), {
      ...form, minExperienceYears: 0, maxExperienceYears: 1, qualification: "B.E.", requiredSkills: ["Design systems"], goodToHaveSkills: ["Accessibility"],
    }, { jd: { fileName: "role.pdf", text: jd, pdfBase64: "" }, now: () => at("20") });
    await decideRequisition(client, org, by(head), request.id, { decision: "approve", inPlan: true }, { jdCaller, now: () => at("20") });
    const position = await openRequisitionPosition(client, org, by(head), request.id, jdCaller);
    assert.deepEqual(readCalls.sort(), ["candidate-search:parse", "position details"]);
    assert.deepEqual([position.title, position.department, position.location, position.openings], ["Engineer", "Operations", "Mumbai", 1]);
    assert.deepEqual([position.designation, position.employmentType, position.education, position.budgetMaxInhand], ["M2", "contract", "B.E.", null]);
    assert.deepEqual([position.filters.expMin, position.filters.expMax, position.filters.locations], [0, 1, ["Mumbai"]]);
    assert.deepEqual(position.filters.keywords?.map(k => [k.text, k.required]), [["Design systems", true], ["Accessibility", false], ["Prototyping", false], ["Figma", false]]);
    assert.deepEqual(draftFromPosition(position).tools, ["Figma"]);
    assert.deepEqual(position.prefer, { roles: ["Engineer"] });
    assert.match(position.summary ?? "", /Runs usability testing/);
    assert.equal(position.jdText, jd);
    assert.deepEqual(position.approvedRequest?.scope, { title: "Engineer", department: "Operations", location: "Mumbai" });
  } finally { await db.close(); }
});

it("keeps a generated JD editable and carries pasted text into the approved position without a PDF", async () => {
  const { db, client } = await setup();
  try {
    const result = await generateRequisitionJd({ roleTitle: "Engineer", goodToHaveSkills: ["AutoCAD"] }, async call => {
      assert.deepEqual(JSON.parse(call.user).goodToHaveSkills, ["AutoCAD"]);
      return { model: "fixture", text: JSON.stringify({ jdText: "Draft duties for the Engineer role." }) };
    });
    assert.match(result.jdText, /Draft duties/);
    const jdText = "Edited duties and AutoCAD as a good-to-have.";
    const request = await createManagerApprovedRequest(client, org, by(manager), { ...form, jdText, goodToHaveSkills: ["AutoCAD"] }, { now: () => at("20") });
    await decideRequisition(client, org, by(head), request.id, { decision: "approve", inPlan: true }, { now: () => at("20"), jdCaller: async call => {
      assert.ok(call.user.includes(jdText));
      return { model: "fixture", text: JSON.stringify(call.label === "position details" ? { title: "Different title", tools: [] } : { summary: "Engineer", must: {}, prefer: {}, keywords: [] }) };
    } });
    const position = await openRequisitionPosition(client, org, by(head), request.id);
    assert.equal(position.jdText, jdText);
    assert.equal(position.jdFileName, null);
    assert.equal(position.title, form.roleTitle);
    assert.deepEqual(position.filters.keywords?.find(skill => skill.text === "AutoCAD"), { text: "AutoCAD", required: false });
  } finally { await db.close(); }
});

it("escalates the whole approval chain after three working days even when the current approver's clock just started", async () => {
  const { db, client } = await setup();
  try {
    await saveOutreachSettings(client, org, { ...DEFAULT_OUTREACH, holidays: ["2026-11-23"] }, by(head));
    const request = await createManagerApprovedRequest(client, org, by(manager), form, { now: () => at("20") });
    await db.query("update recruitment_requisitions set current_level='director', current_approver_id=$1, level_entered_at=$2 where id=$3", [director, at("25"), request.id]);
    const sent: string[] = [];
    const deps: NotifyDeps = { appUrl: "https://app.test", async sendEmail(to, subject) { sent.push(`${to} ${subject}`); },
      async sendWhatsApp() {}, async decisionLink() { return null; }, async matrixRecipients() { return { emails: [], users: [] }; } };
    assert.equal((await getRequisition(client, org, request.id, at("24"))).requisition.approvalOverdue, false);
    assert.equal((await runRequisitionReminders(client, org, deps, at("25"))).escalations, 1);
    assert.equal((await getRequisition(client, org, request.id, at("25"))).requisition.approvalOverdue, true);
    assert.ok(sent.some(s => /director@example.test Escalation: overall approval overdue/.test(s)));
    assert.ok(sent.some(s => /hr_head@example.test Escalation: overall approval overdue/.test(s)));
    assert.equal((await runRequisitionReminders(client, org, deps, at("25"))).escalations, 0);
    await db.query("update recruitment_requisitions set current_level='hr_head', current_approver_id=$1, level_entered_at=$2 where id=$3", [head, at("26"), request.id]);
    assert.equal((await runRequisitionReminders(client, org, deps, at("26"))).escalations, 0);
    assert.equal((await getRequisition(client, org, request.id)).requisition.status, "submitted");
  } finally { await db.close(); }
});
