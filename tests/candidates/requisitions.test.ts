/**
 * Manpower requisitions (owner 2026-11-17; migration 20261117000003), Stages 1 and 2 of the Recruitment Module spec:
 * the form and its number, the last requisition for the same role, the approval gate (HR Head then Director; in plan
 * / out of plan / above the CTC level), the four actions, "nobody approves their own request", the position opened
 * on approval, the alerts and the 24 h / 48 h / 72 h clock. Against the real migrations in PGlite; no message is ever
 * sent (recorded senders only).
 */
import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";

import type { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";

import { requisitionProgress } from "../../backend/lib/candidates/requisition-progress";
import { getPosition, updatePosition } from "../../backend/lib/candidates/positions";
import { requisitionNotifier, runRequisitionReminders, type NotifyDeps } from "../../backend/lib/candidates/requisition-notify";
const runJob = runRequisitionReminders;
import {
  aboveCtcLevel, canDecide, createRequisition, decideRequisition, resolveApprovalRoute, offersDirectorChoice, getRequisition, listRequisitions, loadRecruitmentConfig,
  activeRoles, approverPools, canRaiseRequisitions, loadHiringRequestConfig, mayConfigureApprovals, mayConfigureRaisers, requisitionAccess, roleChoices, saveRaisers, saveRecruitmentConfig, submitRequisition, updateRequisition, withdrawRequisition, workingDaysBetween, type RequisitionEvent,
  canEndorse, confirmStillNeeded, endorseRequisition, hasEndorsed, saveDepartmentHeads, saveRejectionReasons, unassignedRoles,
  checkAgainstHierarchy, hierarchyFromEmployees, recruitmentWorkspaceAccess, requisitionJdPdf, resolveHierarchy, saveHierarchy,
} from "../../backend/lib/candidates/requisitions";

import { DEFAULT_REJECTION_REASONS } from "../../backend/lib/candidates/stage-list";
import { DEFAULT_OUTREACH } from "../../backend/lib/candidates/outreach-settings";
import { workingHoursBetween } from "../../backend/lib/candidates/workdays";

import { freshDb, REQUISITIONS_MIGRATION } from "./db-stub";
import { pgliteSupabase } from "./pglite-supabase";

const ORG = "00000000-0000-0000-0000-00000000000a";
const MANAGER = "00000000-0000-0000-0000-000000000011";
const HR_HEAD = "00000000-0000-0000-0000-000000000012";
const DIRECTOR = "00000000-0000-0000-0000-000000000013";
const HR_BACKUP = "00000000-0000-0000-0000-000000000014";
const TECH = "00000000-0000-0000-0000-000000000016";
const by = (id: string, name: string) => ({ id, name });
const afterWorkingHours = (start: number, hours: number) => {
  const from = new Date(start);
  let at = new Date(start + hours * 3_600_000);
  while (workingHoursBetween(from, at) < hours) at = new Date(+at + 3_600_000);
  return at;
};
const FORM = { roleTitle: "Senior Technical Executive", department: "Facilities", location: "Bengaluru", positions: 2, budgetMinCtc: 400_000, budgetMaxCtc: 600_000, requiredSkills: ["MEP", "BMS"], minExperienceYears: 5, qualification: "B.E. Electrical", targetJoiningDate: "2026-12-15", justification: "Two sites opening in January.", reportingManager: "Priya", requestedInPlan: true, internalMobility: false };

describe("manpower requisitions", () => {
  let db: PGlite;
  let client: SupabaseClient;
  const events: RequisitionEvent[] = [];
  const sent: { channel: "email" | "whatsapp"; to: string; subject: string }[] = [];
  const deps: NotifyDeps = {
    async sendEmail(to, subject) { sent.push({ channel: "email", to, subject }); },
    async sendWhatsApp(phone, campaign) { sent.push({ channel: "whatsapp", to: phone, subject: campaign }); },
    async decisionLink(_orgId, r, approverId) { return `https://app.test/act/${r.id}/${approverId}`; },
    async matrixRecipients() { return { emails: ["hr-inbox@example.com"], users: [] }; },
    appUrl: "https://app.test",
  };
  const notify = (event: RequisitionEvent) => { events.push(event); return requisitionNotifier(client, ORG, deps)(event); };
  const q = async <T>(sql: string, params: unknown[] = []) => (await db.query<T>(sql, params)).rows;

  async function managerApproved(request: Awaited<ReturnType<typeof createRequisition>>) {
    assert.equal(request.currentLevel, "manager");
    const progress = requisitionProgress(request, []);
    assert.equal(progress[0].name, request.currentApproverName);
    assert.equal(progress[0].status, "Awaiting approval");
    assert.equal(progress.at(-1)?.status, "Only if required");
    await assert.rejects(decideRequisition(client, ORG, by(request.raisedBy!, "Requester"), request.id, { decision: "approve" }), /person who raised/);
    return decideRequisition(client, ORG, by(request.currentApproverId!, request.currentApproverName!), request.id, { decision: "approve" });
  }

  before(async () => {
    db = await freshDb();
    await db.query("insert into public.organizations (id) values ($1)", [ORG]);
    for (const [id, name, email, phone, role] of [[MANAGER, "Ravi Kumar", "ravi@example.com", "9876543210", "manager"], [HR_HEAD, "Anita Verma", "anita@example.com", "9876543211", "hr_head"], [DIRECTOR, "Sunil Mehta", "sunil@example.com", null, "director"], [HR_BACKUP, "Deepa Rao", "deepa@example.com", null, "hr_manager"]] as const) {
      await db.query("insert into auth.users (id) values ($1)", [id]);
      await db.query("insert into public.users (id, full_name, email, phone) values ($1, $2, $3, $4)", [id, name, email, phone]);
      await db.query("insert into public.organization_memberships (user_id, organization_id, role) values ($1, $2, $3)", [id, ORG, role]);
    }
    await db.exec("create table employee_profiles(organization_id uuid, user_id uuid, reporting_manager_id uuid, is_active boolean default true)");
    for (const [raiser, manager] of [[MANAGER, HR_HEAD], [HR_HEAD, HR_BACKUP], [TECH, HR_HEAD]]) {
      await db.query("insert into employee_profiles(organization_id,user_id,reporting_manager_id) values ($1,$2,$3)", [ORG, raiser, manager]);
    }
    client = pgliteSupabase(db);
  });
  beforeEach(() => { events.length = 0; sent.length = 0; });
  after(async () => {
    await db.close();
  });

  it("opens Recruitment for HR and reporting users with just their verified roles", async () => {
    const roleReadsOnly = {
      from(table: string) {
        assert.ok(["users", "organization_memberships"].includes(table), `Unexpected workspace access read: ${table}`);
        return client.from(table);
      },
    } as SupabaseClient;
    assert.deepEqual(await recruitmentWorkspaceAccess(roleReadsOnly, HR_HEAD, ORG), {
      hr: true, configure: true, reports: true, audit: true, requests: true,
    });
    assert.deepEqual(await recruitmentWorkspaceAccess(roleReadsOnly, DIRECTOR, ORG), {
      hr: false, configure: false, reports: true, audit: false, requests: true,
    });
    assert.equal((await recruitmentWorkspaceAccess(client, MANAGER, ORG)).requests, false);
    await assert.rejects(recruitmentWorkspaceAccess(client, MANAGER, "00000000-0000-0000-0000-00000000000b"), { status: 403 });
  });

  it("is safe to re-run, numbers requests per organisation and year, and keeps its audit trail insert-only", async () => {
    await db.exec(REQUISITIONS_MIGRATION);
    const [{ n1 }] = await q<{ n1: string }>("select public.recruitment_next_requisition_no($1) as n1", [ORG]);
    const [{ n2 }] = await q<{ n2: string }>("select public.recruitment_next_requisition_no($1) as n2", [ORG]);
    assert.match(n1, /^REQ-\d{4}-0001$/);
    assert.match(n2, /^REQ-\d{4}-0002$/);
    await q("delete from public.recruitment_requisition_counters where organization_id = $1", [ORG]);
  });

  it("refuses to submit until the approvers are set in Settings, then saves them", async () => {
    const draft = await createRequisition(client, ORG, by(MANAGER, "Ravi Kumar"), FORM);
    assert.deepEqual([draft.status, draft.requisitionNo, draft.raisedByName], ["draft", null, "Ravi Kumar"]);
    await assert.rejects(submitRequisition(client, ORG, by(MANAGER, "Ravi Kumar"), draft.id), /Set an HR Head/);
    assert.deepEqual((await loadRecruitmentConfig(client, ORG)).hrHead, { userId: null, backupUserId: null });

    await assert.rejects(saveRecruitmentConfig(client, ORG, { hrHead: { userId: HR_HEAD, backupUserId: HR_HEAD } }), /different person/);
    const saved = await saveRecruitmentConfig(client, ORG, { hrHead: { userId: HR_HEAD, backupUserId: HR_BACKUP }, director: { userId: DIRECTOR }, directorCtcLevel: 1_000_000, targetDays: 30 });
    assert.deepEqual(saved, { candidateApprovalForm: undefined, ctcForm: undefined, hrHead: { userId: HR_HEAD, backupUserId: HR_BACKUP }, director: { userId: DIRECTOR, backupUserId: null }, directorCtcLevel: 1_000_000, targetDays: 30, raisers: { roles: [], userIds: [] }, departmentHeads: [], rejectionReasons: [...DEFAULT_REJECTION_REASONS], offerLetter: "", hierarchy: [], outreach: DEFAULT_OUTREACH });
    const access = await requisitionAccess(client, HR_HEAD, ORG);
    assert.deepEqual([access.seesAll, access.approverLevels, access.configured], [true, ["hr_head"], true]);
    assert.deepEqual((await requisitionAccess(client, MANAGER, ORG)).approverLevels, []);
    assert.equal((await requisitionAccess(client, MANAGER, ORG)).seesAll, false);
    await withdrawRequisition(client, ORG, by(MANAGER, "Ravi Kumar"), draft.id, "test draft");
  });

  // Owner 2026-11-20: the approvers are set in the Tech dashboard's HR Configs tab, by the Tech team and admins.
  it("shows approval actions only for active authorised memberships, including the assigned department head", async () => {
    await db.exec("begin");
    try {
      const draft = await createRequisition(client, ORG, by(MANAGER, "Ravi Kumar"), FORM);
      const request = await submitRequisition(client, ORG, by(MANAGER, "Ravi Kumar"), draft.id).then(managerApproved);
      assert.equal(canDecide(request, HR_HEAD, await requisitionAccess(client, HR_HEAD, ORG)), true);
      for (const active of [null, false]) {
        await q("update organization_memberships set is_active=$1 where organization_id=$2 and user_id=$3", [active, ORG, HR_HEAD]);
        const access = await requisitionAccess(client, HR_HEAD, ORG);
        assert.equal(canDecide(request, HR_HEAD, access), false);
        assert.equal(canDecide({...request,currentLevel:"hod",currentApproverId:HR_HEAD}, HR_HEAD, access), false);
        await assert.rejects(decideRequisition(client, ORG, by(HR_HEAD, "Anita Verma"), request.id, {decision:"approve",inPlan:true}), /active organisation role/);
      }
      await q("update organization_memberships set is_active=true where organization_id=$1 and user_id=$2", [ORG, HR_HEAD]);
      assert.equal(canDecide(request, HR_HEAD, await requisitionAccess(client, HR_HEAD, ORG)), true);
    } finally { await db.exec("rollback"); }
  });

  it("lets only the Tech team and admins change the approvers, and records each change", async () => {
    const ADMIN = "00000000-0000-0000-0000-000000000015";
    for (const [id, name, role] of [[ADMIN, "Org Admin", "org_super_admin"], [TECH, "Tech Person", "tech"]] as const) {
      await db.query("insert into auth.users (id) values ($1)", [id]);
      await db.query("insert into public.users (id, full_name, email) values ($1, $2, null)", [id, name]);
      await db.query("insert into public.organization_memberships (user_id, organization_id, role) values ($1, $2, $3)", [id, ORG, role]);
    }
    assert.equal(await mayConfigureApprovals(client, TECH, ORG), true, "the Tech team sets them (HR Configs)");
    assert.equal(await mayConfigureApprovals(client, ADMIN, ORG), true);
    assert.equal(await mayConfigureApprovals(client, HR_HEAD, ORG), false, "HR sees them, read-only");
    assert.equal(await mayConfigureApprovals(client, MANAGER, ORG), false);

    // Configuration choices must match the approval API role checks.
    const pools = approverPools(
      [{ id: HR_BACKUP, name: "Deepa Rao", department: "Human Resources" }, { id: MANAGER, name: "Ravi Kumar", department: "Operations" }, { id: "x-1", name: "Lohitaksha R", department: "Tech" }],
      [{ userId: HR_HEAD, role: "hr_head" }, { userId: HR_BACKUP, role: "hr_manager" }, { userId: DIRECTOR, role: "director" }, { userId: ADMIN, role: "org_super_admin" }, { userId: MANAGER, role: "manager" }, { userId: TECH, role: "tech" }],
      new Map([[HR_HEAD, "Anita Verma"], [DIRECTOR, "Sunil Mehta"], [ADMIN, "Org Admin"], [TECH, "Tech Person"]]),
    );
    assert.deepEqual(pools.hr.map((p) => p.name), ["Anita Verma", "Deepa Rao", "Tech Person"]);
    assert.deepEqual(pools.directors.map((p) => p.name), ["Anita Verma", "Deepa Rao", "Sunil Mehta", "Tech Person"]);
    await assert.rejects(saveRecruitmentConfig(client, ORG, { director: { userId: MANAGER } }, by(ADMIN, "Org Admin"), pools), /Director must be an active Director, HR or Tech user/);
    await assert.rejects(saveRecruitmentConfig(client, ORG, { hrHead: { userId: MANAGER } }, by(ADMIN, "Org Admin"), pools), /HR Head must be an active HR or Tech user/);

    const previous = await saveRecruitmentConfig(client, ORG, { directorCtcLevel: 1_500_000, targetDays: 21 }, by(ADMIN, "Org Admin"));
    const [change] = await q<{ summary: string; changed_by_name: string }>("select summary, changed_by_name from public.recruitment_stage_changes where organization_id = $1 order by created_at desc limit 1", [ORG]);
    assert.deepEqual(change, { summary: "Hiring approvals: Director above: 15 LPA (was 10 LPA) · target days: 21 (was 30)", changed_by_name: "Org Admin" });
    assert.deepEqual((await requisitionAccess(client, TECH, ORG)).approverLevels, []);
    const techAccess = await requisitionAccess(client, TECH, ORG);
    assert.deepEqual(techAccess.approverLevels, []);
    assert.equal(techAccess.seesAll, false);
    // Back as the tests below expect.
    await saveRecruitmentConfig(client, ORG, { hrHead: previous.hrHead, director: previous.director, directorCtcLevel: 1_000_000, targetDays: 30 });
  });

  it("lets selected HR and Tech users decide at either requisition step and keeps the shared approvers", async () => {
    const staff = "00000000-0000-0000-0000-000000000017";
    await db.exec("begin");
    try {
      await q("insert into auth.users (id) values ($1)", [staff]);
      await q("insert into public.users (id, full_name) values ($1, 'HR Staff')", [staff]);
      await q("insert into public.organization_memberships (user_id, organization_id, role) values ($1, $2, 'hr_ops')", [staff, ORG]);
      const { roles, names } = await activeRoles(client, ORG);
      const pools = approverPools([], roles, names);
      for (const list of [pools.hr, pools.directors]) assert.ok([staff, TECH].every(id => list.some(p => p.id === id)));

      const request = await createRequisition(client, ORG, by(MANAGER, "Ravi Kumar"), { ...FORM, submit: true }).then(managerApproved);
      assert.equal(request.currentApproverId, HR_HEAD);
      const shared = await loadRecruitmentConfig(client, ORG);
      const tech = by(TECH, "Tech Person");
      assert.equal(canDecide(request, TECH, await requisitionAccess(client, TECH, ORG)), false);
      const slots = { hrHead: { userId: staff, backupUserId: TECH }, director: { userId: staff, backupUserId: TECH } };
      await saveRecruitmentConfig(client, ORG, slots, tech, pools);
      const configured = await loadHiringRequestConfig(client, ORG);
      assert.deepEqual([configured.hrHead, configured.director], [slots.hrHead, slots.director]);
      const after = await loadRecruitmentConfig(client, ORG);
      assert.deepEqual([after.hrHead, after.director], [shared.hrHead, shared.director]);

      const access = await requisitionAccess(client, TECH, ORG);
      assert.equal(access.seesAll, false);
      assert.deepEqual(access.approverLevels, ["hr_head", "director"]);
      assert.ok((await listRequisitions(client, ORG, { ...access, userId: TECH })).some(r => r.id === request.id));
      assert.equal(canDecide(request, TECH, access), true);
      await q("update organization_memberships set is_active=false where user_id=$1 and organization_id=$2", [TECH, ORG]);
      assert.ok(!(await activeRoles(client, ORG)).roles.some(r => r.userId === TECH));
      await assert.rejects(decideRequisition(client, ORG, tech, request.id, { decision: "approve", inPlan: false }), /active organisation role/);
      await q("update organization_memberships set is_active=true where user_id=$1 and organization_id=$2", [TECH, ORG]);
      const passed = await decideRequisition(client, ORG, tech, request.id, { decision: "approve", inPlan: false });
      assert.deepEqual([passed.currentLevel, passed.currentApproverId], ["director", DIRECTOR]);
      assert.equal(canDecide(passed, staff, await requisitionAccess(client, staff, ORG)), true);
      assert.equal((await decideRequisition(client, ORG, by(staff, "HR Staff"), request.id, { decision: "approve" }, { via: "link" })).status, "approved");
    } finally { await db.exec("rollback"); }
  });

  it("lets the explicitly assigned Tech department head approve only that department's pending HOD step", async () => {
    const tech = "00000000-0000-0000-0000-000000000016";
    const admin = "00000000-0000-0000-0000-000000000015";
    await db.exec("begin");
    try {
      await saveDepartmentHeads(client, ORG, {heads:[{department:"Tech",userId:tech,reviewRequisitions:true},{department:"Facilities",userId:HR_BACKUP}]});
      const request = await createRequisition(client, ORG, by(MANAGER, "Ravi Kumar"), {...FORM,department:"Tech",submit:true}).then(managerApproved);
      assert.equal(request.currentLevel, "hod");
      assert.equal(request.currentApproverId, tech);
      assert.equal(canDecide(request, tech, await requisitionAccess(client, tech, ORG)), true);
      assert.equal(canDecide(request, admin, await requisitionAccess(client, admin, ORG)), false);
      assert.equal(canDecide(request, HR_BACKUP, await requisitionAccess(client, HR_BACKUP, ORG)), false);
      await assert.rejects(decideRequisition(client, ORG, by(admin, "Org Admin"), request.id, {decision:"approve"}), /Only the department head/);
      await assert.rejects(decideRequisition(client, ORG, by(HR_BACKUP, "Facilities Head"), request.id, {decision:"approve"}), /Only the department head/);
      await q("update organization_memberships set is_active=false where organization_id=$1 and user_id=$2", [ORG,tech]);
      assert.equal(canDecide(request, tech, await requisitionAccess(client, tech, ORG)), false);
      await assert.rejects(decideRequisition(client, ORG, by(tech, "Tech Head"), request.id, {decision:"approve"}), /active organisation role/);
      await q("update organization_memberships set is_active=true where organization_id=$1 and user_id=$2", [ORG,tech]);
      const passed = await decideRequisition(client, ORG, by(tech, "Tech Head"), request.id, {decision:"approve"});
      assert.equal(passed.currentLevel, "hr_head");
      assert.equal(canDecide(passed, tech, await requisitionAccess(client, tech, ORG)), false);
      await assert.rejects(decideRequisition(client, ORG, by(tech, "Tech Head"), request.id, {decision:"approve",inPlan:true}), /Only the HR Head/);
      const self = await createRequisition(client, ORG, by(tech, "Tech Head"), {...FORM,department:"Tech",submit:true}).then(managerApproved);
      assert.equal(self.currentLevel, "hr_head");
      await assert.rejects(decideRequisition(client, ORG, by(tech, "Tech Head"), self.id, {decision:"approve",inPlan:true}), /person who raised it/);
    } finally { await db.exec("rollback"); }
  });

  // Owner 2026-11-20: who may raise a request (their sidebar item) is set by the Tech team and admins.
  it("lets only the roles and people the Tech team picked raise requests", async () => {
    assert.equal(await canRaiseRequisitions(client, MANAGER, ORG), false, "nobody until set");
    assert.equal((await requisitionAccess(client, MANAGER, ORG)).canRaise, false);
    const TECH = "00000000-0000-0000-0000-000000000016";
    assert.equal(await mayConfigureRaisers(client, TECH, ORG), true);
    assert.equal(await mayConfigureRaisers(client, HR_HEAD, ORG), false, "HR does not decide who raises");
    assert.ok((await roleChoices(client, ORG)).includes("manager"));

    await assert.rejects(saveRaisers(client, ORG, { roles: ["Manager!"], userIds: [] }), /Unknown role/);
    const saved = await saveRaisers(client, ORG, { roles: ["manager", "manager"], userIds: [DIRECTOR] }, by(TECH, "Tech Person"));
    assert.deepEqual(saved, { roles: ["manager"], userIds: [DIRECTOR] });
    assert.equal(await canRaiseRequisitions(client, MANAGER, ORG), true, "by role");
    assert.equal((await recruitmentWorkspaceAccess(client, MANAGER, ORG)).requests, true);
    assert.equal(await canRaiseRequisitions(client, DIRECTOR, ORG), true, "by name");
    assert.equal(await canRaiseRequisitions(client, HR_BACKUP, ORG), false, "HR no longer raises");
    assert.equal((await requisitionAccess(client, MANAGER, ORG)).canRaise, true);
    const [change] = await q<{ summary: string }>("select summary from public.recruitment_stage_changes where organization_id = $1 order by created_at desc limit 1", [ORG]);
    assert.equal(change.summary, "Who can raise hiring requests: roles manager; people Sunil Mehta");

    // An approvals save keeps who may raise.
    await saveRecruitmentConfig(client, ORG, { targetDays: 30 });
    assert.deepEqual((await loadRecruitmentConfig(client, ORG)).raisers, { roles: ["manager"], userIds: [DIRECTOR] });
  });

  it("keeps HR's rejection reasons, each once, and other settings saves keep them (owner 2026-11-21)", async () => {
    await assert.rejects(saveRejectionReasons(client, ORG, { reasons: [] }), /at least one/);
    await assert.rejects(saveRejectionReasons(client, ORG, { reasons: ["x".repeat(61)] }), /1 to 60/);
    assert.deepEqual(await saveRejectionReasons(client, ORG, { reasons: [" Salary  mismatch ", "salary mismatch", "Other"] }, by(HR_HEAD, "Anita Verma")), ["Salary mismatch", "Other"]);
    await saveRecruitmentConfig(client, ORG, { targetDays: 30 });
    assert.deepEqual((await loadRecruitmentConfig(client, ORG)).rejectionReasons, ["Salary mismatch", "Other"]);
    await saveRejectionReasons(client, ORG, { reasons: [...DEFAULT_REJECTION_REASONS] });
  });

  it("Stage 1: the form is checked, the request gets its ID on submission, and the last request for the same role is shown", async () => {
    await assert.rejects(createRequisition(client, ORG, by(MANAGER, "Ravi Kumar"), { ...FORM, budgetMinCtc: 700_000 }), /minimum is above/);
    await assert.rejects(createRequisition(client, ORG, by(MANAGER, "Ravi Kumar"), { ...FORM, requestType: "replacement" }), /who is being replaced/);
    await assert.rejects(createRequisition(client, ORG, by(MANAGER, "Ravi Kumar"), { ...FORM, justification: "", submit: true }), /justification/);

    const first = await createRequisition(client, ORG, by(MANAGER, "Ravi Kumar"), { ...FORM, submit: true }, { notify }).then(managerApproved);
    assert.match(first.requisitionNo ?? "", /^REQ-\d{4}-0001$/);
    assert.deepEqual([first.status, first.currentLevel, first.currentApproverId, first.currentApproverName], ["submitted", "hr_head", HR_HEAD, "Anita Verma"]);
    assert.deepEqual(events.map((e) => e.kind), ["awaiting", "raised"]);
    // The HR Head is emailed (with the one-time link) and messaged; the matrix's extra inbox is emailed too. Owner
    // 2026-11-24: the Director hears of the new request ("raised"); the HR Head already has it, the raiser raised it.
    const awaitingSent = [["email", "anita@example.com"], ["email", "hr-inbox@example.com"]].concat(process.env.AISENSY_REQUISITION_AWAITING_CAMPAIGN ? [["whatsapp", "919876543211"]] : []);
    assert.deepEqual(sent.map((s) => [s.channel, s.to]), [...awaitingSent, ["email", "sunil@example.com"]]);
    assert.equal((await q<{ n: number }>("select count(*)::int as n from public.recruitment_requisition_notices where requisition_id = $1 and kind = 'awaiting' and ok", [first.id]))[0].n, awaitingSent.length);
    assert.equal((await q<{ n: number }>("select count(*)::int as n from public.recruitment_requisition_notices where requisition_id = $1 and kind = 'raised' and ok", [first.id]))[0].n, 1);

    const { approvals } = await getRequisition(client, ORG, first.id);
    assert.deepEqual(approvals.map((a) => [a.action, a.level, a.byName]), [["approved", "manager", "Anita Verma"], ["submitted", "manager", "Ravi Kumar"]]);
    await assert.rejects(updateRequisition(client, ORG, by(MANAGER, "Ravi Kumar"), first.id, { positions: 3 }), /with the approvers/);

    const second = await createRequisition(client, ORG, by(MANAGER, "Ravi Kumar"), { ...FORM, positions: 1 });
    assert.deepEqual((await getRequisition(client, ORG, second.id)).requisition.previous, { id: first.id, requisitionNo: first.requisitionNo, status: "submitted", createdAt: first.createdAt });
    await withdrawRequisition(client, ORG, by(MANAGER, "Ravi Kumar"), second.id, null);
  });

  it("Stage 2, in plan: the HR Head approves, the role becomes a position, and the Director is notified", async () => {
    const r = (await listRequisitions(client, ORG, { userId: HR_HEAD, seesAll: true })).find((x) => x.status === "submitted")!;
    assert.ok(r, "the first request waits at the HR Head");
    const access = await requisitionAccess(client, HR_HEAD, ORG);
    assert.equal(canDecide(r, HR_HEAD, access), true);
    assert.equal(canDecide(r, DIRECTOR, await requisitionAccess(client, DIRECTOR, ORG)), false, "it waits at the HR Head, not the Director");

    await assert.rejects(decideRequisition(client, ORG, by(MANAGER, "Ravi Kumar"), r.id, { decision: "approve", inPlan: true }), /cannot be approved by the person who raised/);
    await assert.rejects(decideRequisition(client, ORG, by(DIRECTOR, "Sunil Mehta"), r.id, { decision: "approve", inPlan: true }), /Only the HR Head/);
    await assert.rejects(decideRequisition(client, ORG, by(HR_HEAD, "Anita Verma"), r.id, { decision: "approve" }), /Tick whether the role is in the approved plan/);
    await assert.rejects(decideRequisition(client, ORG, by(HR_HEAD, "Anita Verma"), r.id, { decision: "reject" }), /reason for rejecting/);

    const approved = await decideRequisition(client, ORG, by(HR_HEAD, "Anita Verma"), r.id, { decision: "approve", inPlan: true }, { notify });
    assert.deepEqual([approved.status, approved.inPlan, approved.needsDirector, approved.currentLevel], ["approved", true, false, null]);
    assert.ok(approved.positionId, "the role becomes active: a position is opened");
    const position = await getPosition(client, ORG, approved.positionId!);
    assert.deepEqual([position.title, position.department, position.location, position.openings, position.education, position.hiringManager, position.targetDays], ["Senior Technical Executive", "Facilities", "Bengaluru", 2, "B.E. Electrical", "Ravi Kumar", 30]);
    assert.deepEqual(position.filters.keywords?.map((k) => k.text), ["MEP", "BMS"]);
    assert.match(position.summary ?? "", /REQ-\d{4}-0001 raised by Ravi Kumar.*₹4 LPA to ₹6 LPA/);
    // Spec A03: the role is open, so HR is told to assign a recruiter (owner 2026-11-21).
    assert.deepEqual(events.map((e) => e.kind), ["decided", "role_opened", "director_informed"]);
    assert.ok(sent.some((s) => s.to === "ravi@example.com" && /approved/.test(s.subject)), "the manager is told");
    assert.ok(sent.some((s) => s.to === "sunil@example.com" && /For your information/.test(s.subject)), "the Director is notified");
    const { approvals } = await getRequisition(client, ORG, r.id);
    assert.deepEqual(approvals.map((a) => [a.action, a.inPlan]), [["position_opened", null], ["approved", true], ["approved", null], ["submitted", null]]);
    await assert.rejects(q("update public.recruitment_requisition_approvals set action = 'rejected' where requisition_id = $1", [r.id]), /insert-only/);
  });

  it("Stage 2, out of plan or above the CTC level: the HR Head reviews, the Director approves", async () => {
    const outOfPlan = await createRequisition(client, ORG, by(MANAGER, "Ravi Kumar"), { ...FORM, roleTitle: "Facility Manager", submit: true }, { notify }).then(managerApproved);
    const toDirector = await decideRequisition(client, ORG, by(HR_HEAD, "Anita Verma"), outOfPlan.id, { decision: "approve", inPlan: false }, { notify });
    assert.deepEqual([toDirector.status, toDirector.inPlan, toDirector.needsDirector, toDirector.currentLevel, toDirector.currentApproverId], ["submitted", false, true, "director", DIRECTOR]);
    assert.deepEqual(events.map((e) => e.kind), ["awaiting", "raised", "awaiting"]);
    assert.ok(sent.some((s) => s.to === "sunil@example.com" && /awaits your approval/.test(s.subject)));
    await assert.rejects(decideRequisition(client, ORG, by(HR_HEAD, "Anita Verma"), outOfPlan.id, { decision: "approve", inPlan: false }), /Only the Director/);
    const approved = await decideRequisition(client, ORG, by(DIRECTOR, "Sunil Mehta"), outOfPlan.id, { decision: "approve" }, { notify });
    assert.deepEqual([approved.status, approved.positionId !== null], ["approved", true]);
    assert.equal(events.filter((e) => e.kind === "director_informed").length, 0, "the Director decided it, so is not 'notified'");

    // In plan, but above the CTC level set in Settings (10 LPA): the Director approves regardless.
    const config = await loadRecruitmentConfig(client, ORG);
    assert.equal(aboveCtcLevel(config, 1_200_000), true);
    assert.equal(aboveCtcLevel(config, 1_000_000), false);
    const costly = await createRequisition(client, ORG, by(MANAGER, "Ravi Kumar"), { ...FORM, roleTitle: "Head of Operations", budgetMinCtc: 1_000_000, budgetMaxCtc: 1_500_000, submit: true }).then(managerApproved);
    const passed = await decideRequisition(client, ORG, by(HR_HEAD, "Anita Verma"), costly.id, { decision: "approve", inPlan: true });
    assert.deepEqual([passed.currentLevel, passed.needsDirector, passed.inPlan], ["director", true, true]);
    assert.equal((await getRequisition(client, ORG, costly.id)).approvals[0].reason, "Above the CTC level: the Director approves");
    await decideRequisition(client, ORG, by(DIRECTOR, "Sunil Mehta"), costly.id, { decision: "reject", reason: "Not this quarter." });
    assert.deepEqual((await getRequisition(client, ORG, costly.id)).requisition.status, "rejected");
  });

  it("allows the second configured Director to decide immediately and gives each Director their own notification", async () => {
    const previous = await loadRecruitmentConfig(client, ORG);
    try {
      await q("update users set email='second@example.com' where id=$1",[TECH]);
      await q("update organization_memberships set role='director' where user_id=$1 and organization_id=$2",[TECH,ORG]);
      const slots = {director:{userId:DIRECTOR, backupUserId:TECH}, hrHead:{userId:HR_HEAD,backupUserId:HR_BACKUP}};
      await saveRecruitmentConfig(client,ORG,slots);
      const r=await createRequisition(client,ORG,by(MANAGER,"Ravi Kumar"),{...FORM,submit:true}).then(managerApproved);
      const pending=await decideRequisition(client,ORG,by(HR_HEAD,"Anita Verma"),r.id,{decision:"approve",inPlan:false},{notify});
      assert.equal(pending.currentApproverId,DIRECTOR);
      const recipients = sent.filter(m=>m.subject.includes('awaits your approval')).map(m=>m.to);
      assert.ok(recipients.includes("sunil@example.com") && recipients.includes("second@example.com"));
      assert.ok(canDecide(pending,TECH,await requisitionAccess(client,TECH,ORG)));
      assert.equal((await decideRequisition(client,ORG,by(TECH,"Second Director"),r.id,{decision:"approve"})).status,"approved");
      await assert.rejects(decideRequisition(client,ORG,by(DIRECTOR,"First Director"),r.id,{decision:"approve"}),/nothing to decide/);
    } finally {
      await saveRecruitmentConfig(client, ORG, { director: previous.director, hrHead: previous.hrHead });
      await q("update organization_memberships set role='tech' where user_id=$1 and organization_id=$2", [TECH, ORG]);
      await q("update users set email=null where id=$1", [TECH]);
    }
  });

  it("permits the configured HR backup to approve at exactly 48 elapsed hours and records who stepped in", async () => {
    const r = await createRequisition(client, ORG, by(MANAGER, "Ravi Kumar"), { ...FORM, submit: true }).then(managerApproved);
    const pending = await decideRequisition(client, ORG, by(HR_HEAD, "Anita Verma"), r.id, { decision: "approve", inPlan: false });
    const deadline = Date.parse(pending.levelEnteredAt!) + 48 * 3600000;
    const decide = (id:string, decision:string, time:number) => decideRequisition(client, ORG, by(id,"Acting HR"), r.id,
      {decision,reason:"Reviewed",expectedLevel:"director"},{now:()=>new Date(time)});
    await assert.rejects(decide(HR_BACKUP,"approve",deadline-1), /Only the Director/);
    await assert.rejects(decide(HR_BACKUP,"reject",deadline), /Only the Director/);
    await assert.rejects(decide(MANAGER,"approve",deadline), /person who raised/);
    await assert.rejects(decide(TECH,"approve",deadline), /Only the Director/);
    assert.equal((await decide(HR_BACKUP,"approve",deadline)).status,"approved");
    const { approvals }=await getRequisition(client,ORG,r.id);
    assert.ok(approvals.some(a=>a.level==="director" && a.byName==="Acting HR" && a.reason?.includes("48 hours")));
    await assert.rejects(decide(DIRECTOR,"approve",deadline), /nothing to decide/);
  });

  it("send back for change, put on hold, resume, withdraw", async () => {
    const r = await createRequisition(client, ORG, by(MANAGER, "Ravi Kumar"), { ...FORM, roleTitle: "Security Supervisor", submit: true }).then(managerApproved);
    const sentBack = await decideRequisition(client, ORG, by(HR_BACKUP, "Deepa Rao"), r.id, { decision: "send_back", reason: "Add the reporting manager." }, { notify });
    assert.deepEqual([sentBack.status, sentBack.currentLevel], ["sent_back", null]);
    assert.ok(sent.some((s) => s.to === "ravi@example.com" && /sent back/.test(s.subject)));
    await assert.rejects(decideRequisition(client, ORG, by(HR_HEAD, "Anita Verma"), r.id, { decision: "approve", inPlan: true }), /nothing to decide/);
    // The manager changes it and resubmits: the same number, a fresh clock at the HR Head.
    const resubmitted = await updateRequisition(client, ORG, by(MANAGER, "Ravi Kumar"), r.id, { reportingManager: "Priya Nair", submit: true }).then(managerApproved);
    assert.deepEqual([resubmitted.status, resubmitted.requisitionNo, resubmitted.currentLevel, resubmitted.reportingManager], ["submitted", r.requisitionNo, "hr_head", "Priya Nair"]);

    const held = await decideRequisition(client, ORG, by(HR_HEAD, "Anita Verma"), r.id, { decision: "hold", reason: "Budget review next week." });
    assert.deepEqual([held.status, held.holdReason, held.currentLevel], ["on_hold", "Budget review next week.", "hr_head"]);
    await assert.rejects(decideRequisition(client, ORG, by(HR_HEAD, "Anita Verma"), r.id, { decision: "approve", inPlan: true }), /Resume it first/);
    const resumed = await decideRequisition(client, ORG, by(HR_HEAD, "Anita Verma"), r.id, { decision: "resume" });
    assert.deepEqual([resumed.status, resumed.holdSince], ["submitted", null]);

    const withdrawn = await withdrawRequisition(client, ORG, by(MANAGER, "Ravi Kumar"), r.id, "Role no longer needed.");
    assert.deepEqual([withdrawn.status, withdrawn.decisionReason], ["withdrawn", "Role no longer needed."]);
    await assert.rejects(withdrawRequisition(client, ORG, by(HR_HEAD, "Anita Verma"), r.id, null), /Only the person who raised/);
    assert.deepEqual((await getRequisition(client, ORG, r.id)).approvals.map((a) => a.action), ["withdrawn", "resumed", "on_hold", "approved", "submitted", "sent_back", "approved", "submitted"]);
  });

  it("resolves the manager account, blocks missing or self assignments and routes an HR request to its backup", async () => {
    const config = await loadRecruitmentConfig(client, ORG);
    assert.ok(offersDirectorChoice("Saniel@worksquare.in"));
    assert.ok(offersDirectorChoice("rushabh@worksquare.in"));
    assert.equal(offersDirectorChoice("someone@example.com"), false);
    const route = await resolveApprovalRoute(client, ORG, MANAGER, "Facilities", config);
    assert.deepEqual(route.steps.map(s => [s.level, s.id]), [["manager", HR_HEAD], ["hr_head", HR_HEAD], ["director", DIRECTOR]]);
    await assert.rejects(resolveApprovalRoute(client, ORG, DIRECTOR, "Facilities", config), /distinct reporting manager/);
    await q("update employee_profiles set reporting_manager_id=user_id where user_id=$1", [MANAGER]);
    try {
      await assert.rejects(resolveApprovalRoute(client, ORG, MANAGER, "Facilities", config), /distinct reporting manager/);
    } finally {
      await q("update employee_profiles set reporting_manager_id=$1 where user_id=$2", [HR_HEAD, MANAGER]);
    }
    const own = await createRequisition(client, ORG, by(HR_HEAD, "Anita Verma"), { ...FORM, roleTitle: "HR Executive", submit: true }).then(managerApproved);
    assert.equal(own.currentApproverId, HR_BACKUP);
    await assert.rejects(decideRequisition(client, ORG, by(HR_HEAD, "Anita Verma"), own.id, { decision: "approve", inPlan: true }), /cannot be approved by the person who raised/);
    // The manager sees only their own requests and those waiting on them; the HR Head sees all.
    assert.equal((await listRequisitions(client, ORG, { userId: MANAGER, seesAll: false })).some((x) => x.id === own.id), false);
    assert.equal((await listRequisitions(client, ORG, { userId: HR_BACKUP, seesAll: false })).some((x) => x.id === own.id), true);
    await withdrawRequisition(client, ORG, by(HR_HEAD, "Anita Verma"), own.id, null);
  });

  it("reminds the approver at 24 h and 48 h and escalates at 72 h, once each per level", async () => {
    const r = await createRequisition(client, ORG, by(MANAGER, "Ravi Kumar"), { ...FORM, roleTitle: "Pantry Executive", submit: true }, { notify }).then(request => decideRequisition(client, ORG, by(HR_HEAD, "Anita Verma"), request.id, { decision: "approve" }, { notify }));
    const t0 = new Date(r.levelEnteredAt!).getTime();
    const at = (hours: number) => afterWorkingHours(t0, hours);
    // Only this test's counters (the job also chases holds and unassigned roles, tested below).
    const runRequisitionReminders = async (...a: Parameters<typeof runJob>) => { const x = await runJob(...a); return { reminders: x.reminders, escalations: x.escalations }; };
    assert.deepEqual(await runRequisitionReminders(client, ORG, deps, at(10)), { reminders: 0, escalations: 0 });
    assert.deepEqual(await runRequisitionReminders(client, ORG, deps, at(25)), { reminders: 1, escalations: 0 });
    assert.ok(sent.some((s) => s.to === "anita@example.com" && /^Reminder:/.test(s.subject)));
    assert.deepEqual(await runRequisitionReminders(client, ORG, deps, at(30)), { reminders: 0, escalations: 0 }, "the 24 h reminder goes once");
    assert.deepEqual(await runRequisitionReminders(client, ORG, deps, at(50)), { reminders: 1, escalations: 0 });
    sent.length = 0;
    assert.deepEqual(await runRequisitionReminders(client, ORG, deps, at(73)), { reminders: 0, escalations: 1 });
    assert.ok(sent.some((s) => s.to === "sunil@example.com" && /^Escalation/.test(s.subject)), "at the HR Head's level, the Director is the escalation");
    assert.deepEqual(await runRequisitionReminders(client, ORG, deps, at(100)), { reminders: 0, escalations: 0 });
    const kinds = (await q<{ kind: string }>("select kind from public.recruitment_requisition_notices where requisition_id = $1 and level = 'hr_head' and channel = 'email' and recipient = 'anita@example.com' order by created_at", [r.id])).map((n) => n.kind);
    assert.deepEqual(kinds, ["awaiting", "reminder_24", "reminder_48"]);

    // Passed to the Director: the clock starts again at that level.
    await decideRequisition(client, ORG, by(HR_HEAD, "Anita Verma"), r.id, { decision: "approve", inPlan: false }, { now: () => at(100) });
    assert.deepEqual(await runRequisitionReminders(client, ORG, deps, at(110)), { reminders: 0, escalations: 0 });
    assert.deepEqual(await runRequisitionReminders(client, ORG, deps, at(125)), { reminders: 1, escalations: 0 });
    await withdrawRequisition(client, ORG, by(MANAGER, "Ravi Kumar"), r.id, null);
  });

  // Owner 2026-11-21 ("go ahead with all"): the spec's department head, A03 (assign a recruiter) and A24 (on hold).
  it("department heads see and endorse their departments' requests; endorsing approves nothing", async () => {
    const HEAD = "00000000-0000-0000-0000-000000000017";
    const TECH = "00000000-0000-0000-0000-000000000016";
    await db.query("insert into auth.users (id) values ($1) on conflict do nothing", [HEAD]);
    await db.query("insert into public.users (id, full_name, email) values ($1, 'Meena Iyer', 'meena@example.com') on conflict do nothing", [HEAD]);
    await db.query("insert into public.organization_memberships (user_id, organization_id, role) values ($1, $2, 'supervisor')", [HEAD, ORG]);

    await assert.rejects(saveDepartmentHeads(client, ORG, { heads: [{ department: "Facilities", userId: HEAD }, { department: " facilities", userId: MANAGER }] }), /listed twice/);
    await assert.rejects(saveDepartmentHeads(client, ORG, { heads: [{ department: "Facilities", userId: HEAD }] }, undefined, new Set([MANAGER])), /Task Manager/);
    assert.deepEqual(await saveDepartmentHeads(client, ORG, { heads: [{ department: " Facilities ", userId: HEAD, reviewRequisitions: true }] }, by(TECH, "Tech Person")), [{ department: "Facilities", userId: HEAD, reviewRequisitions: true }]);
    const [change] = await q<{ summary: string }>("select summary from public.recruitment_stage_changes where organization_id = $1 order by created_at desc limit 1", [ORG]);
    assert.equal(change.summary, "Department heads: Facilities — Meena Iyer");
    await saveRecruitmentConfig(client, ORG, { targetDays: 30 });
    assert.deepEqual((await loadRecruitmentConfig(client, ORG)).departmentHeads, [{ department: "Facilities", userId: HEAD, reviewRequisitions: true }], "an approvals save keeps them");
    const access = await requisitionAccess(client, HEAD, ORG);
    assert.deepEqual([access.headOf, access.member, access.canRaise], [["facilities"], true, false]);

    const draft = await createRequisition(client, ORG, by(MANAGER, "Ravi Kumar"), { ...FORM, roleTitle: "Electrician" });
    const other = await createRequisition(client, ORG, by(MANAGER, "Ravi Kumar"), { ...FORM, roleTitle: "Accountant", department: "Finance", submit: true }).then(managerApproved);
    events.length = 0; sent.length = 0;
    // Owner 2026-11-24: the department head decides first.
    const r = await createRequisition(client, ORG, by(MANAGER, "Ravi Kumar"), { ...FORM, roleTitle: "Plumber", department: "FACILITIES", submit: true }, { notify }).then(managerApproved);
    assert.deepEqual([r.currentLevel, r.currentApproverId], ["hod", HEAD]);
    assert.deepEqual(events.map((e) => e.kind), ["awaiting", "department_head", "raised"]);
    assert.ok(sent.some((s) => s.to === "meena@example.com"), "the head is asked");
    assert.ok(sent.some((s) => s.to === "anita@example.com" && /awaits your approval/.test(s.subject)), "the HR Head hears of it");
    assert.ok(sent.some((s) => s.to === "sunil@example.com" && /^New hiring request/.test(s.subject)), "the Director hears of it");
    assert.ok(!sent.some((s) => s.to === "meena@example.com" && /^New hiring request/.test(s.subject)), "the head is not told twice");

    const seen = await listRequisitions(client, ORG, { userId: HEAD, seesAll: false, headOf: access.headOf });
    assert.deepEqual([seen.some((x) => x.id === r.id), seen.some((x) => x.id === draft.id), seen.some((x) => x.id === other.id)], [true, false, false], "their department's submitted requests only");
    assert.equal(canDecide(r, HEAD, access), true);
    assert.equal(canEndorse(r, HEAD, access, false), false, "at their own level the head approves, not endorses");
    const hrAccess = await requisitionAccess(client, HR_HEAD, ORG);
    assert.equal(canDecide(r, HR_HEAD, hrAccess), false, "the HR Head waits for the head");
    await assert.rejects(decideRequisition(client, ORG, by(HR_HEAD, "Anita Verma"), r.id, { decision: "approve", inPlan: true }), /Only the department head/);
    await assert.rejects(decideRequisition(client, ORG, by(HEAD, "Meena Iyer"), r.id, { decision: "hold" }), /reason for putting it on hold/);
    const passed = await decideRequisition(client, ORG, by(HEAD, "Meena Iyer"), r.id, { decision: "approve", reason: "Needed for the new tower." }, { notify });
    assert.deepEqual([passed.status, passed.currentLevel, passed.currentApproverId, passed.inPlan], ["submitted", "hr_head", HR_HEAD, null], "on to the HR Head");
    assert.equal(await hasEndorsed(client, ORG, r.id, HEAD), true, "approving counts: nothing left to endorse");
    await assert.rejects(endorseRequisition(client, ORG, by(HEAD, "Meena Iyer"), r.id, null), /already endorsed/);
    const { approvals } = await getRequisition(client, ORG, r.id);
    assert.deepEqual([approvals[0].action, approvals[0].level, approvals[0].byName, approvals[0].reason], ["approved", "hod", "Meena Iyer", "Needed for the new tower."]);

    // 48 h without the head: it passes to the HR Head on its own; the head may still endorse it there.
    const quiet = await createRequisition(client, ORG, by(MANAGER, "Ravi Kumar"), { ...FORM, roleTitle: "Carpenter", submit: true }).then(managerApproved);
    const t0 = new Date(quiet.levelEnteredAt!).getTime();
    sent.length = 0;
    const job = async (hours: number) => runRequisitionReminders(client, ORG, deps, afterWorkingHours(t0, hours));
    assert.equal((await job(25)).reminders >= 1, true, "the head is reminded at 24 h");
    assert.ok(sent.some((s) => s.to === "meena@example.com" && /^Reminder:/.test(s.subject)));
    sent.length = 0;
    await job(49);
    const moved = (await getRequisition(client, ORG, quiet.id)).requisition;
    assert.deepEqual([moved.currentLevel, moved.currentApproverId], ["hr_head", HR_HEAD], "passed to the HR Head");
    assert.ok(sent.some((s) => s.to === "anita@example.com" && /awaits your approval/.test(s.subject)), "the HR Head is asked");
    assert.equal((await getRequisition(client, ORG, quiet.id)).approvals[0].action, "escalated");
    assert.equal(canEndorse(moved, HEAD, access, await hasEndorsed(client, ORG, quiet.id, HEAD)), true);
    const endorsed = await endorseRequisition(client, ORG, by(HEAD, "Meena Iyer"), quiet.id, null);
    assert.deepEqual([endorsed.status, endorsed.currentLevel, endorsed.endorsedBy], ["submitted", "hr_head", ["Meena Iyer"]], "endorsing approves nothing");
    await assert.rejects(endorseRequisition(client, ORG, by(HR_HEAD, "Anita Verma"), quiet.id, null), /Only the head/);

    // On hold at the head for over 48 h: the HR Head may decide in the head's place, as the HR Head.
    const held = await createRequisition(client, ORG, by(MANAGER, "Ravi Kumar"), { ...FORM, roleTitle: "Mason", submit: true }).then(managerApproved);
    await decideRequisition(client, ORG, by(HEAD, "Meena Iyer"), held.id, { decision: "hold", reason: "Waiting for the site plan." });
    const later = () => afterWorkingHours(+new Date(held.levelEnteredAt!), 50);
    assert.equal(canDecide((await getRequisition(client, ORG, held.id)).requisition, HR_HEAD, hrAccess, later()), true);
    await decideRequisition(client, ORG, by(HR_HEAD, "Anita Verma"), held.id, { decision: "resume" }, { now: later });
    const steppedIn = await decideRequisition(client, ORG, by(HR_HEAD, "Anita Verma"), held.id, { decision: "approve", inPlan: true }, { now: () => new Date(later().getTime() + 60_000) }).catch((e: Error) => e);
    // The resume restarted the head's 48 h, so the HR Head must wait again.
    assert.match(String(steppedIn), /Only the department head/);
    const afterWait = () => afterWorkingHours(+later(), 49);
    const done = await decideRequisition(client, ORG, by(HR_HEAD, "Anita Verma"), held.id, { decision: "approve", inPlan: true }, { now: afterWait });
    assert.deepEqual([done.status, done.inPlan], ["approved", true]);
    const step = (await getRequisition(client, ORG, held.id)).approvals.find((a) => a.action === "approved")!;
    assert.deepEqual([step.level, /in place of the department head/.test(step.reason ?? "")], ["hr_head", true]);

    for (const x of [draft, other, r, quiet]) await withdrawRequisition(client, ORG, by(MANAGER, "Ravi Kumar"), x.id, null);
    // The tests below route through the HR Head directly.
    await saveDepartmentHeads(client, ORG, { heads: [] });
  });

  it("an approved request opens a role with no recruiter: HR is told, and the HR Head after 48 h without one", async () => {
    const r = await createRequisition(client, ORG, by(MANAGER, "Ravi Kumar"), { ...FORM, roleTitle: "Fire Safety Officer", department: "Safety", submit: true }).then(managerApproved);
    events.length = 0; sent.length = 0;
    const approved = await decideRequisition(client, ORG, by(HR_HEAD, "Anita Verma"), r.id, { decision: "approve", inPlan: true }, { notify });
    const position = await getPosition(client, ORG, approved.positionId!);
    assert.deepEqual([position.recruiterId, position.recruiterName], [null, null], "the approver is not the recruiter");
    assert.ok(events.some((e) => e.kind === "role_opened"));
    assert.ok(sent.some((s) => s.to === "deepa@example.com" && /assign a recruiter/.test(s.subject)), "the HR team is told");

    const t0 = new Date(approved.decidedAt!).getTime();
    const notices = async () => (await q<{ n: number }>("select count(*)::int as n from public.recruitment_requisition_notices where requisition_id = $1 and kind = 'unassigned_48'", [r.id]))[0].n;
    await runRequisitionReminders(client, ORG, deps, afterWorkingHours(t0, 24));
    assert.equal(await notices(), 0);
    sent.length = 0;
    await runRequisitionReminders(client, ORG, deps, afterWorkingHours(t0, 49));
    assert.ok((await notices()) > 0);
    assert.ok(sent.some((s) => s.to === "anita@example.com" && /No recruiter yet: Fire Safety Officer/.test(s.subject)), "the HR Head");
    const once = await notices();
    await runRequisitionReminders(client, ORG, deps, afterWorkingHours(t0, 60));
    assert.equal(await notices(), once, "once");

    assert.equal((await listRequisitions(client, ORG, { userId: HR_HEAD, seesAll: true })).find((x) => x.id === r.id)?.pipelineCount, 0, "the tracker's candidates in pipeline");
    assert.equal((await updatePosition(client, ORG, position.id, { recruiterId: HR_BACKUP })).recruiterId, HR_BACKUP);
    assert.equal((await unassignedRoles(client, ORG, afterWorkingHours(t0, 60))).some((x) => x.id === r.id), false, "assigned: no more alerts");
  });

  it("on hold over 15 days: the raiser is asked on day 15 and 20, the HR Head on day 25; 'still needed' tells the approver", async () => {
    const r = await createRequisition(client, ORG, by(MANAGER, "Ravi Kumar"), { ...FORM, roleTitle: "Housekeeping Supervisor", department: "Housekeeping", submit: true }).then(managerApproved);
    await assert.rejects(confirmStillNeeded(client, ORG, by(MANAGER, "Ravi Kumar"), r.id, null), /not on hold/);
    const held = await decideRequisition(client, ORG, by(HR_HEAD, "Anita Verma"), r.id, { decision: "hold", reason: "Budget review." });
    const t0 = new Date(held.holdSince!).getTime();
    const holds = async (days: number) => (await runRequisitionReminders(client, ORG, deps, afterWorkingHours(t0, days * 24 + 1))).holdChasers;
    sent.length = 0;
    assert.equal(await holds(10), 0);
    assert.equal(await holds(16), 1);
    assert.ok(sent.some((s) => s.to === "ravi@example.com" && /still needed\?/.test(s.subject)), "the raiser is asked");
    assert.equal(await holds(17), 0, "once");

    await assert.rejects(confirmStillNeeded(client, ORG, by(HR_HEAD, "Anita Verma"), r.id, null), /Only the person who raised/);
    events.length = 0; sent.length = 0;
    await confirmStillNeeded(client, ORG, by(MANAGER, "Ravi Kumar"), r.id, "Still needed for January.", { notify });
    assert.deepEqual(events.map((e) => e.kind), ["still_needed"]);
    assert.ok(sent.some((s) => s.to === "anita@example.com" && /^Still needed/.test(s.subject)), "the approver is told");
    assert.equal(await holds(21), 0, "confirmed: not asked again");
    sent.length = 0;
    assert.equal(await holds(26), 1);
    assert.ok(sent.some((s) => s.to === "anita@example.com" && /On hold 25 days/.test(s.subject)), "the HR Head at day 25");
    assert.equal(await holds(27), 0);
    assert.equal((await getRequisition(client, ORG, r.id)).approvals[0].action, "still_needed");
    await withdrawRequisition(client, ORG, by(MANAGER, "Ravi Kumar"), r.id, null);
  });

  // Bug fix 2026-11-24: two approvers clicking at once could both approve (two approval rows, two positions).
  it("lets only one of two approvers deciding at the same moment win, and opens one position", async () => {
    const r = await createRequisition(client, ORG, by(MANAGER, "Ravi Kumar"), { ...FORM, roleTitle: "Race Test Role", submit: true }).then(managerApproved);
    const results = await Promise.allSettled([
      decideRequisition(client, ORG, by(HR_HEAD, "Anita Verma"), r.id, { decision: "approve", inPlan: true }),
      decideRequisition(client, ORG, by(HR_BACKUP, "Deepa Rao"), r.id, { decision: "approve", inPlan: true }),
    ]);
    assert.equal(results.filter((x) => x.status === "fulfilled").length, 1, "exactly one approval goes through");
    const lost = results.find((x) => x.status === "rejected") as PromiseRejectedResult;
    assert.equal(lost.reason.status, 409);
    const [{ n }] = await q<{ n: number }>("select count(*)::int as n from public.recruitment_requisition_approvals where requisition_id = $1 and action = 'approved'", [r.id]);
    assert.equal(n, 2, "manager approval and exactly one HR approval");
    const [{ p }] = await q<{ p: number }>("select count(*)::int as p from public.recruitment_requisition_approvals where requisition_id = $1 and action = 'position_opened'", [r.id]);
    assert.equal(p, 1, "one position opened");
    assert.equal((await getRequisition(client, ORG, r.id)).requisition.status, "approved");
  });

  it("submits a double-clicked request once", async () => {
    const draft = await createRequisition(client, ORG, by(MANAGER, "Ravi Kumar"), { ...FORM, roleTitle: "Double Submit Role" });
    const results = await Promise.allSettled([
      submitRequisition(client, ORG, by(MANAGER, "Ravi Kumar"), draft.id),
      submitRequisition(client, ORG, by(MANAGER, "Ravi Kumar"), draft.id),
    ]);
    assert.equal(results.filter((x) => x.status === "fulfilled").length, 1);
    const after = (await getRequisition(client, ORG, draft.id)).requisition;
    assert.equal(after.status, "submitted");
    assert.match(after.requisitionNo ?? "", /^REQ-\d{4}-\d{4}$/);
    const [{ n }] = await q<{ n: number }>("select count(*)::int as n from public.recruitment_requisition_approvals where requisition_id = $1 and action = 'submitted'", [draft.id]);
    assert.equal(n, 1);
    await withdrawRequisition(client, ORG, by(MANAGER, "Ravi Kumar"), draft.id, null);
  });

  // Bug fix 2026-11-24: old one-time links stay usable after the request moves on, and the HR Head's link decision
  // revoked the Director's fresh link. Links are now revoked before new ones are issued, and kept on a resume.
  it("revokes earlier decision links whenever the request moves on, but not on a resume", async () => {
    const revoked: string[] = [];
    const linkDeps: NotifyDeps = { ...deps, async revokeLinks(id) { revoked.push(id); } };
    const linkNotify = (event: RequisitionEvent) => requisitionNotifier(client, ORG, linkDeps)(event);
    const r = await createRequisition(client, ORG, by(MANAGER, "Ravi Kumar"), { ...FORM, roleTitle: "Link Test Role", submit: true }, { notify: linkNotify }).then(managerApproved);
    assert.deepEqual(revoked, [r.id], "submitted: links from before are revoked, then the HR Head's goes out");
    await decideRequisition(client, ORG, by(HR_HEAD, "Anita Verma"), r.id, { decision: "hold", reason: "Budget review." }, { notify: linkNotify });
    assert.equal(revoked.length, 2, "on hold");
    await decideRequisition(client, ORG, by(HR_HEAD, "Anita Verma"), r.id, { decision: "resume" }, { notify: linkNotify });
    assert.equal(revoked.length, 2, "a resume keeps the links");
    sent.length = 0;
    await decideRequisition(client, ORG, by(HR_HEAD, "Anita Verma"), r.id, { decision: "approve", inPlan: false }, { notify: linkNotify });
    assert.equal(revoked.length, 3, "on to the Director: the HR Head's links go before the Director's is issued");
    assert.ok(sent.some((s) => s.to === "sunil@example.com"), "the Director is asked, with the link issued after the revoke");
    await decideRequisition(client, ORG, by(DIRECTOR, "Sunil Mehta"), r.id, { decision: "send_back", reason: "Lower the band." }, { notify: linkNotify });
    assert.equal(revoked.length, 4, "sent back: no old link can decide the edited request");
  });

  it("requires the requester's plan status and internal mobility, and keeps the role to the hierarchy unless raised under Others", async () => {
    await assert.rejects(createRequisition(client, ORG, by(MANAGER, "Ravi Kumar"), { ...FORM, requestedInPlan: null, submit: true }), /In plan or Out of plan/);
    await assert.rejects(createRequisition(client, ORG, by(MANAGER, "Ravi Kumar"), { ...FORM, internalMobility: null, submit: true }), /internal mobility/);

    const master = hierarchyFromEmployees([
      { department: "Facilities", designation: "Technician" }, { department: " facilities ", designation: "Senior Technical Executive" },
      { department: "Facilities", designation: "technician" }, { department: "Finance", designation: null }, { department: null, designation: "Driver" },
    ]);
    assert.deepEqual(master, [{ department: "Facilities", designations: ["Senior Technical Executive", "Technician"] }, { department: "Finance", designations: [] }]);
    const fromMaster = resolveHierarchy(await loadRecruitmentConfig(client, ORG), master);
    assert.equal(fromMaster.source, "employee_master");
    assert.equal(checkAgainstHierarchy(fromMaster, { department: "Facilities", role_title: "senior technical executive", role_is_new: false }), null);
    assert.match(checkAgainstHierarchy(fromMaster, { department: "Facilities", role_title: "Pilot", role_is_new: false }) ?? "", /Others/);
    assert.equal(checkAgainstHierarchy(fromMaster, { department: "Facilities", role_title: "Pilot", role_is_new: true }), null, "a new designation under Others");
    assert.match(checkAgainstHierarchy(fromMaster, { department: "Marketing", role_title: "Designer", role_is_new: true }) ?? "", /department from the list/);
    assert.equal(checkAgainstHierarchy(fromMaster, { department: "Finance", role_title: "Accountant", role_is_new: false }), null, "no designations listed: any role");
    assert.equal(checkAgainstHierarchy({ departments: [], source: "employee_master" }, { department: "x", role_title: "y", role_is_new: false }), null, "no list: nothing checked");

    await assert.rejects(createRequisition(client, ORG, by(MANAGER, "Ravi Kumar"), { ...FORM, roleTitle: "Pilot", submit: true }, { hierarchy: fromMaster }), /Others/);
    const fresh = await createRequisition(client, ORG, by(MANAGER, "Ravi Kumar"), { ...FORM, roleTitle: "Pilot", roleIsNew: true, internalMobility: true, submit: true }, { hierarchy: fromMaster }).then(managerApproved);
    assert.deepEqual([fresh.status, fresh.roleIsNew, fresh.internalMobility, fresh.structureNote], ["submitted", true, true, null]);
    await withdrawRequisition(client, ORG, by(MANAGER, "Ravi Kumar"), fresh.id, null);

    // HR's own list (HR Configs) wins over the employee master; empty goes back to it.
    await assert.rejects(saveHierarchy(client, ORG, { departments: [{ department: "Ops", designations: [] }, { department: "ops", designations: [] }] }), /listed twice/);
    const TECH = "00000000-0000-0000-0000-000000000016";
    assert.deepEqual(await saveHierarchy(client, ORG, { departments: [{ department: " Operations ", designations: ["Community Manager", "community manager", "Cluster Head"] }] }, by(TECH, "Tech Person")),
      [{ department: "Operations", designations: ["Cluster Head", "Community Manager"] }]);
    const config = await loadRecruitmentConfig(client, ORG);
    assert.deepEqual(resolveHierarchy(config, master), { departments: [{ department: "Operations", designations: ["Cluster Head", "Community Manager"] }], source: "configured" });
    await saveRecruitmentConfig(client, ORG, { targetDays: 30 });
    assert.equal((await loadRecruitmentConfig(client, ORG)).hierarchy.length, 1, "an approvals save keeps it");
    assert.deepEqual(await saveHierarchy(client, ORG, { departments: [] }), []);
  });

  it("enforces the requester's department and carries the JD and zero-to-one range into the approved position", async () => {
    const manager = by(MANAGER, "Ravi Kumar");
    const department = { requesterDepartment: "Facilities" };
    await assert.rejects(createRequisition(client, ORG, manager, { ...FORM, department: "Finance" }, department), /own department/);
    await assert.rejects(createRequisition(client, ORG, manager, FORM, { requesterDepartment: null }), /employee profile/);
    const pdf = Buffer.from("%PDF-fixture");
    const draft = await createRequisition(client, ORG, manager, { ...FORM, minExperienceYears: 0, maxExperienceYears: 1, requestedInPlan: false }, {
      ...department, jd: { fileName: "JD.pdf", text: "Position requires 0 to 1 years of experience.", pdfBase64: pdf.toString("base64") },
    });
    await assert.rejects(updateRequisition(client, ORG, manager, draft.id, { maxExperienceYears: 0, minExperienceYears: 2 }, department), /at least the minimum/);
    await assert.rejects(updateRequisition(client, ORG, manager, draft.id, { department: "Finance" }, department), /own department/);
    await assert.rejects(submitRequisition(client, ORG, manager, draft.id, { requesterDepartment: "Finance" }), /own department/);
    assert.deepEqual([draft.minExperienceYears, draft.maxExperienceYears, draft.requestedInPlan, draft.jdFileName], [0, 1, false, "JD.pdf"]);
    assert.deepEqual(await requisitionJdPdf(client, ORG, draft.id), new Uint8Array(pdf));
    const submitted = await submitRequisition(client, ORG, manager, draft.id, department).then(managerApproved);
    const reviewed = await decideRequisition(client, ORG, by(HR_HEAD, "Anita Verma"), submitted.id, { decision: "approve", inPlan: true }, {
      jdCaller: async () => { throw new Error("Position reader unavailable"); },
    });
    assert.deepEqual([reviewed.requestedInPlan, reviewed.inPlan], [false, true]);
    const position = await getPosition(client, ORG, reviewed.positionId!);
    assert.equal(position.jdText, "Position requires 0 to 1 years of experience.");
    assert.equal(position.jdFileName, "JD.pdf");
    assert.deepEqual([position.filters.expMin, position.filters.expMax], [0, 1]);
  });

  it("tells everyone involved in the app as well: the approver, and the raiser, HR Head and Director of each decision", async () => {
    const inApp: { userIds: string[]; title: string }[] = [];
    const appDeps: NotifyDeps = { ...deps, async notifyInApp(_orgId, userIds, n) { inApp.push({ userIds: [...userIds].sort(), title: n.title }); } };
    const appNotify = (event: RequisitionEvent) => requisitionNotifier(client, ORG, appDeps)(event);
    const r = await createRequisition(client, ORG, by(MANAGER, "Ravi Kumar"), { ...FORM, roleTitle: "In-app Role", submit: true }, { notify: appNotify }).then(managerApproved);
    assert.deepEqual(inApp.map((n) => [n.userIds, n.title.split(":")[0]]), [[[HR_HEAD], "Your decision"], [[DIRECTOR], "New hiring request"]]);
    inApp.length = 0;
    await decideRequisition(client, ORG, by(HR_HEAD, "Anita Verma"), r.id, { decision: "send_back", reason: "Lower the band." }, { notify: appNotify });
    assert.deepEqual(inApp.map((n) => n.userIds), [[MANAGER, DIRECTOR].sort()], "the raiser and the Director, not the HR Head who decided");
    sent.length = 0;
    inApp.length = 0;
    const back = await updateRequisition(client, ORG, by(MANAGER, "Ravi Kumar"), r.id, { submit: true }, { notify: appNotify }).then(managerApproved);
    assert.equal(back.status, "submitted");
    await decideRequisition(client, ORG, by(HR_HEAD, "Anita Verma"), r.id, { decision: "reject", reason: "Not this quarter." }, { notify: appNotify });
    assert.ok(sent.some((s) => s.to === "sunil@example.com" && /For your information: hiring request .* rejected/.test(s.subject)), "the Director is emailed the decision");
    assert.ok(!sent.some((s) => s.to === "anita@example.com" && /For your information/.test(s.subject)), "not the one who decided");
  });

  it("counts the SLA in working days, Monday to Saturday", () => {
    // Thursday 2026-11-19 09:00 to Tuesday 2026-11-24 09:00: Fri, Sat, (Sun skipped), Mon, Tue = 4 working days.
    assert.equal(workingDaysBetween(new Date("2026-11-19T09:00:00Z"), new Date("2026-11-24T09:00:00Z")), 4);
    assert.equal(workingDaysBetween(new Date("2026-11-19T09:00:00Z"), new Date("2026-11-19T18:00:00Z")), 0);
  });

  it("returns a submitted hiring request before running its deliveries", async () => {
    const deferred: Array<() => Promise<void>> = [];
    const notify = requisitionNotifier(client, ORG, { ...deps, deferDelivery: work => deferred.push(work) });
    const r = await createRequisition(client, ORG, by(MANAGER, "Ravi Kumar"), { ...FORM, roleTitle: "Deferred delivery", submit: true }, { notify }).then(managerApproved);
    assert.equal(r.status, "submitted");
    assert.equal(sent.length, 0);
    await Promise.all(deferred.map(work => work()));
    assert.ok(sent.some(message => message.to === "anita@example.com" && message.subject.includes("awaits your approval")));
  });
});
