/**
 * Owner 2026-11-24 (23 Nov HR meeting): the configurable job application form, bulk WhatsApp / email outreach, and the
 * automatic outreach when a hiring request is approved. Against the real migrations in PGlite; no message is ever sent
 * (the senders are fakes: owner rule, no WhatsApp sends in tests).
 */
import assert from "node:assert/strict";
import { positionDesignation } from "../../backend/lib/candidates/position-designation";
import { readFileSync } from "node:fs";
import { after, before, describe, it } from "node:test";

import type { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";

import { listActions, setBlacklist } from "../../backend/lib/candidates/actions";
import { filterOptions, filterRecords, topOptions, getFullRecord, parseFilters, resumeFieldAvailability } from "../../backend/lib/candidates/filter-search";
import { APPLICATION_SOURCE, personalLink, openLink, publicForm, submitApplication, listApplications, FormError, recordFieldsFrom } from "../../backend/lib/candidates/applications";
import {
  cancelCampaign, campaignSends, createCampaign, getCampaign, previewCampaign, processCampaign, type CampaignSenders,
} from "../../backend/lib/candidates/outreach-campaigns";
import {
  DEFAULT_APPLICATION_FORM, DEFAULT_OUTREACH, fillTemplate, stageNotification, toOutreachSettings, validateOutreachSettings, whatsappParams, type OutreachSettings,
} from "../../backend/lib/candidates/outreach-settings";
import { addMembers, createPosition, listMembers, listPositions, moveMember } from "../../backend/lib/candidates/positions";
import { DEFAULT_STAGES, findStage } from "../../backend/lib/candidates/stage-list";
import { createRecord, getRecord, listRecords } from "../../backend/lib/candidates/records";
import { loadRecruitmentConfig, saveOutreachSettings, saveRecruitmentConfig } from "../../backend/lib/candidates/requisitions";
import { processResumeText } from "../../backend/lib/candidates/resume-text";
import { processResumeExtraction } from "../../backend/lib/candidates/resume-extract";
import { deleteResumeFile, type ResumeStorage } from "../../backend/lib/candidates/resumes";

import { freshDb,installScreeningWorkflow } from "./db-stub";
import { pgliteSupabase } from "./pglite-supabase";

const ORG = "00000000-0000-0000-0000-00000000000a";
const USER = "00000000-0000-0000-0000-000000000001";
const ME = { id: USER, name: "Roohi" };
/** Tuesday 2026-11-24, 11:00 IST. */
const WORKING = () => new Date("2026-11-24T05:30:00Z");
/** Tuesday 2026-11-24, 02:00 IST. */
const NIGHT = () => new Date("2026-11-23T20:30:00Z");

describe("job application form and outreach", () => {
  let db: PGlite;
  let client: SupabaseClient;
  let positionId: string;
  const whatsapp: { phone: string; campaignName: string; templateParams: string[] }[] = [];
  const senders: CampaignSenders = {
    async whatsapp(o) { whatsapp.push(o); return { success: true, providerReference: `wa-${whatsapp.length}` }; },
    async email() { throw new Error("no email in these tests"); },
    now: WORKING,
  };
  const add = async (fields: Record<string, unknown>) => (await createRecord(client, ORG, USER, fields)).record;

  before(async () => {
    db = await freshDb();
    await db.exec('create role service_role');
    await db.exec(readFileSync('supabase/migrations/20261128000005_recruitment_sourcing_reports.sql','utf8'));
    await db.query("insert into public.organizations (id) values ($1)", [ORG]);
    await db.query("insert into auth.users (id) values ($1)", [USER]);
    await db.query("insert into public.users (id, full_name, email) values ($1, 'Roohi', 'roohi@example.com') on conflict do nothing", [USER]);
    await installScreeningWorkflow(db);
    client = pgliteSupabase(db);
    positionId = (await createPosition(client, ORG, ME, { title: "Senior Graphic Designer", location: "Mumbai" })).id;
  });
  after(async () => { await db.close(); });

  it("validates HR's settings and fills the placeholders, never sending a gap", () => {
    assert.deepEqual(validateOutreachSettings(DEFAULT_OUTREACH), DEFAULT_OUTREACH);
    const without = { ...DEFAULT_OUTREACH, applicationForm: { ...DEFAULT_APPLICATION_FORM, fields: DEFAULT_APPLICATION_FORM.fields.filter((f) => f.target !== "email") } };
    assert.throws(() => validateOutreachSettings(without), /Keep a question for "Email"/);
    const optionalPhone = { ...DEFAULT_OUTREACH, applicationForm: { ...DEFAULT_APPLICATION_FORM, fields: DEFAULT_APPLICATION_FORM.fields.map((f) => (f.target === "phone" ? { ...f, required: false } : f)) } };
    assert.throws(() => validateOutreachSettings(optionalPhone), /must stay required/);
    const badPlaceholder = { ...DEFAULT_OUTREACH, templates: [{ ...DEFAULT_OUTREACH.templates[1], body: "Hi {{salary}}" }] };
    assert.throws(() => validateOutreachSettings(badPlaceholder), /\{\{salary\}\}/);
    assert.throws(() => validateOutreachSettings({ ...DEFAULT_OUTREACH, templates: [{ ...DEFAULT_OUTREACH.templates[0], campaign: "" }] }), /campaign name/);
    assert.deepEqual(toOutreachSettings({ templates: "rubbish" }), DEFAULT_OUTREACH, "anything invalid falls back to the defaults");

    assert.deepEqual(fillTemplate("Hi {{first_name}}, the {{role}} role", { first_name: "Asha", role: null }), { text: "Hi Asha, the {{role}} role", gaps: ["role"] });
    const wa = DEFAULT_OUTREACH.templates[0];
    assert.deepEqual(whatsappParams(wa, { first_name: "Asha", role: "Designer", location: "Mumbai\nWest", application_link: "https://x/apply/t" }), { params: ["Asha", "Designer", "Mumbai West", "https://x/apply/t"], gaps: [] });
    assert.deepEqual(whatsappParams(wa, { first_name: "Asha" }).gaps, ["role", "location", "application_link"]);
  });

  it("saves the settings for HR, and keeps them when the approvals are saved", async () => {
    const next: OutreachSettings = { ...DEFAULT_OUTREACH, companyName: "Autopilot Offices", auto: { ...DEFAULT_OUTREACH.auto, maxPerRequest: 2 } };
    await assert.rejects(saveOutreachSettings(client, ORG, { ...next, templates: [] , auto: { ...next.auto, enabled: true, whatsappTemplateId: null, emailTemplateId: null } }), /pick a WhatsApp or an email template/);
    await saveOutreachSettings(client, ORG, next, ME);
    await saveRecruitmentConfig(client, ORG, { targetDays: 25 });
    assert.equal((await loadRecruitmentConfig(client, ORG)).outreach.auto.maxPerRequest, 2, "an approvals save keeps the outreach settings");
  });

  it("gives each candidate one link per position, and an open link per position for postings", async () => {
    const r = await add({ fullName: "Asha Rao", phone: "9876511111", email: "asha@example.com" });
    const a = await personalLink(client, ORG, { candidateId: r.candidateId, applicationId: r.id, positionId, createdBy: USER });
    const b = await personalLink(client, ORG, { candidateId: r.candidateId, applicationId: r.id, positionId, createdBy: USER });
    assert.equal(a.token, b.token, "the same link is reused");
    assert.match(a.url, /\/apply\/[A-Za-z0-9_-]{32}$/);
    const open1 = await openLink(client, ORG, positionId, USER);
    assert.equal((await openLink(client, ORG, positionId, USER)).token, open1.token);
    assert.notEqual(open1.token, a.token);
    const form = await publicForm(client, a.token);
    assert.deepEqual([form?.role, form?.location, form?.firstName], ["Senior Graphic Designer", "Mumbai", "Asha"], "a personal link greets by first name only");
    assert.ok(form?.referralUrl);
    const referralToken = new URL(form.referralUrl,'https://app.example.test').pathname.split('/').at(-1)!;
    assert.notEqual(referralToken,a.token);
    assert.equal((await publicForm(client, referralToken))?.firstName,null);
    assert.equal((await publicForm(client, a.token))?.referralUrl,form.referralUrl);
    assert.equal((await publicForm(client, open1.token))?.firstName, null);
    assert.equal(await publicForm(client, "x".repeat(32)), null, "an unknown link opens nothing");
  });

  it("keeps a referred application and its resume for HR to review before adding the candidate", async () => {
    const referrer = await add({fullName:"Anita Sharma",phone:"9876598122"});
    const link = await openLink(client, ORG, positionId, USER, "Candidate referral", referrer.candidateId);
    const stored: string[] = [];
    const storage = { async upload(path: string) { stored.push(path); return { error: null }; } };
    const answers = {
      full_name: "Vikram Shah", email: "VIKRAM@example.com", phone: "+91 98765 22222", city: "Mumbai", total_exp: "6.5", expected_salary: "85000",
      notice: "30", skills: "Figma, Illustrator, figma", reason: "Growth",
    };
    const pdf = { name: "vikram.pdf", type: "application/pdf", bytes: new Uint8Array([37, 80, 68, 70]) };
    await assert.rejects(submitApplication(client, link.token, { answers, consent: false, resume: pdf, ip: "1.1.1.1", userAgent: "t" }, storage), (e) => e instanceof FormError && /consent/.test(e.message));
    await assert.rejects(submitApplication(client, link.token, { answers: { ...answers, email: "nope" }, consent: true, resume: pdf, ip: null, userAgent: null }, storage), (e) => e instanceof FormError && e.fieldId === "email");
    await assert.rejects(submitApplication(client, link.token, { answers, consent: true, resume: null, ip: null, userAgent: null }, storage), (e) => e instanceof FormError && e.fieldId === "resume", "the resume is required");
    await assert.rejects(submitApplication(client, link.token, { answers, consent: true, resume: { ...pdf, type: "image/png" }, ip: null, userAgent: null }, storage), /PDF or Word/);

    const done = await submitApplication(client, link.token, { answers, consent: true, resume: pdf, ip: "1.1.1.1", userAgent: "t" }, storage);
    assert.match(done.thanks, /Thank you/);
    assert.equal(stored.length, 1);
    assert.match(stored[0], new RegExp(`^applications/${ORG}/[0-9a-f-]{36}\\.pdf$`));
    const { applications } = await listApplications(client, ORG, { positionId });
    const app = applications[0];
    assert.deepEqual([app.name, app.email, app.hasResume, app.via, app.positionTitle], ["Vikram Shah", "vikram@example.com", true, "open", "Senior Graphic Designer"]);
    const record = await getRecord(client, ORG, app.applicationId!);
    assert.deepEqual([record.fullName, record.candidateSource, record.role, record.totalExpMonths, record.expectedInhand, record.noticePeriodDays, record.location],
      ["Vikram Shah", "Candidate referral", "Senior Graphic Designer", 78, 85000, 30, "Mumbai"]);
    assert.equal(record.hasJobApplication, true);
    assert.equal((await listMembers(client, ORG, positionId)).some(m => m.candidateId === record.candidateId),false,"HR explicitly adds the applicant to a position");
    assert.equal(app.read,false);
    assert.deepEqual([app.source,app.referrer],["Candidate referral","Anita Sharma"]);
    await db.query("update recruitment_applications set read_at=now() where id=$1", [app.id]);
    assert.equal((await listApplications(client, ORG, {positionId})).applications.find(a=>a.id===app.id)?.read,true);
    assert.ok((await listActions(client, ORG, record.candidateId)).some((a) => a.action === "remark" && a.meta.kind === "application_form"), "written in the history");

    // The same person applying again is matched (by email), not duplicated.
    await submitApplication(client, link.token, { answers: { ...answers, phone: "9876522222", notice: "15" }, consent: true, resume: pdf, ip: null, userAgent: null }, storage);
    const again = (await listApplications(client, ORG, { positionId })).applications[0];
    assert.equal((await getRecord(client, ORG, again.applicationId!)).candidateId, record.candidateId);
    assert.deepEqual(recordFieldsFrom(DEFAULT_APPLICATION_FORM, { skills: "A, b, a", preferred_locations: "Pune; Thane" }), { skills: ["A", "b", "a"], preferredLocations: ["Pune", "Thane"] });

    const queued = (await db.query<{ id: string; text_status: string; storage_path: string }>(
      "select id,text_status,storage_path from candidate_resume_files where candidate_id=$1", [record.candidateId],
    )).rows;
    assert.deepEqual(queued.map(file => [file.storage_path, file.text_status]), [[stored[0], "pending"]], "the same bytes are queued once");
    const other = await submitApplication(client, link.token, { answers: { ...answers, full_name: "Asha Rao", email: "asha.form@example.com", phone: "9876522991" },
      consent: true, resume: pdf, ip: null, userAgent: null }, storage);
    const otherApplication = (await listApplications(client, ORG, { positionId })).applications.find(a => a.id === other.applicationId)!;
    assert.notEqual(otherApplication.candidateId, record.candidateId);
    assert.ok(otherApplication.hasResume);
    assert.ok((await listActions(client, ORG, otherApplication.candidateId!)).some(a => a.meta.kind === "application_resume_review"));
    const removed: string[] = [];
    const files: ResumeStorage = {
      async download(path) { assert.equal(path, stored[0]); return { data: new Blob([pdf.bytes]), error: null }; },
      async remove(paths) { removed.push(...paths); return { data: null, error: null }; },
      async createSignedUploadUrl() { throw new Error("The original file should be reused"); },
      async createSignedUrl() { throw new Error("Signing a link is outside this test"); },
      async createSignedUrls() { throw new Error("Signing links is outside this test"); },
      async list() { throw new Error("Listing files is outside this test"); },
    };
    await processResumeText(client, files, ORG, { read: async () => "Vikram Shah Resume\nvikram@example.com\nExperience\nEducation\nSkills: Typography" });
    const extracted = await processResumeExtraction(client, ORG, { caller: async () => ({ model: "fixture", text: JSON.stringify({
      fullName: "Vikram Shah", currentCompany: "Design Lab", currentDesignation: "Graphic Designer", location: "Pune", totalExperienceMonths: 75,
      industry: "Design", skills: ["Typography"], education: { ug: "B.Des", pg: null, ppg: null, institute: "Design School", educationType: null, degreeYear: 2021 },
      pastCompanies: [], preferredLocations: [], careerBreak: null, defenceBackground: null, summary: "Graphic designer specialising in typography.",
    }) }) });
    assert.equal(extracted.done, 1);
    const updated = await getFullRecord(client, ORG, record.id);
    assert.deepEqual([updated.currentOrganization, updated.currentDesignation, updated.location, updated.totalExpMonths], ["Design Lab", "Graphic Designer", "Mumbai", 78]);
    assert.equal(updated.extras?.ugQualification, "B.Des");
    assert.ok(updated.extras?.skills?.includes("Typography"));
    assert.ok(updated.extras?.skills?.includes("Figma"));
    await deleteResumeFile(client, files, ORG, queued[0].id);
    assert.deepEqual(removed, [], "removing a library entry leaves the application attachment available");
  });

  it("updates the linked profile, keeps revisions in activity, and only reopens responses for their owner", async (t) => {
    const settings = (await loadRecruitmentConfig(client, ORG)).outreach;
    t.after(() => saveOutreachSettings(client, ORG, settings, ME));
    const enableEdits = (allowEdits: boolean) => saveOutreachSettings(client, ORG, {
      ...settings, applicationForm: { ...settings.applicationForm, allowEdits, fields: [...settings.applicationForm.fields,
        { id: "work_modes", label: "Work arrangements", type: "checkbox", options: ["On-site, weekdays", "Hybrid"], target: null, required: true },
        { id: "shift", label: "Shift", type: "radio", options: ["Day", "Night"], target: null, required: true },
      ] },
    }, ME);
    const record = await add({ fullName: "Rina Shah", location: "Old city", noticePeriodDays: 60, candidateSource: "Referral" });
    await saveOutreachSettings(client, ORG, {
      ...settings, templates: settings.templates.map(template => template.id === "email_job_opening" ? { ...template, body: "Please apply." } : template),
    }, ME);
    await assert.rejects(createCampaign(client, ORG, ME, {
      jobApplication: true, applicationIds: [record.id], positionId, emailTemplateId: "email_job_opening",
    }), /template needs the application link/);
    const link = await personalLink(client, ORG, { candidateId: record.candidateId, applicationId: record.id, positionId, createdBy: USER });
    const storage = { async upload() { return { error: null }; } };
    const input = {
      answers: { full_name: "Rina Shah", email: "rina@example.com", phone: "9876522345", city: "Pune", total_exp: "5",
        notice: "45", expected_salary: "85000", preferred_locations: "Pune", work_modes: ["On-site, weekdays", "Hybrid"], shift: "Day" },
      consent: true, ip: null, userAgent: null,
      resume: { name: "rina.pdf", type: "application/pdf", bytes: new Uint8Array([37, 80, 68, 70]) },
    };
    await enableEdits(false);
    await assert.rejects(submitApplication(client, link.token, { ...input, answers: { ...input.answers, work_modes: [] } }, storage),
      error => error instanceof FormError && error.fieldId === "work_modes");
    await assert.rejects(submitApplication(client, link.token, { ...input, answers: { ...input.answers, work_modes: ["Invalid"] } }, storage),
      error => error instanceof FormError && error.fieldId === "work_modes");
    await assert.rejects(submitApplication(client, link.token, { ...input, answers: { ...input.answers, shift: "Invalid" } }, storage),
      error => error instanceof FormError && error.fieldId === "shift");
    const first = await submitApplication(client, link.token, input, storage);
    assert.deepEqual((await getFullRecord(client, ORG, record.id)).extras?.preferredLocations, ["Pune"]);
    assert.equal((await publicForm(client, link.token))?.submitted, true);
    assert.equal((await publicForm(client, link.token))?.editResponse, undefined);
    await assert.rejects(submitApplication(client, link.token, { ...input, revision: first.applicationId }, storage), { status: 409 });

    await enableEdits(true);
    assert.equal((await publicForm(client, link.token))?.editResponse?.answers.city, "Pune");
    assert.deepEqual((await publicForm(client, link.token))?.editResponse?.answers.work_modes, input.answers.work_modes);
    const edit = { ...input, resume: null, revision: first.applicationId,
      answers: { ...input.answers, city: "Mumbai", notice: "30", preferred_locations: "", work_modes: ["Hybrid"], shift: "Night" } };
    const attempts = await Promise.allSettled([
      submitApplication(client, link.token, edit, storage),
      submitApplication(client, link.token, edit, storage),
    ]);
    assert.equal(attempts.filter(result => result.status === "fulfilled").length, 1);
    assert.equal(attempts.filter(result => result.status === "rejected" && result.reason.status === 409).length, 1);
    const current = await getFullRecord(client, ORG, record.id);
    assert.deepEqual([current.location, current.noticePeriodDays, current.candidateSource, current.extras?.preferredLocations ?? []], ["Mumbai", 30, "Referral", []]);
    const { applications } = await listApplications(client, ORG, { candidateId: record.candidateId });
    assert.deepEqual(applications.map(r => [r.applicationId, r.answers.city, r.resumeName]), [[record.id, "Mumbai", "rina.pdf"], [record.id, "Pune", "rina.pdf"]]);
    assert.equal(applications[0].questionLabels.city, "Current city");
    assert.deepEqual(applications[0].answers.work_modes, ["Hybrid"]);
    assert.equal(applications[0].answers.shift, "Night");
    assert.deepEqual((await listActions(client, ORG, record.candidateId)).filter(a => String(a.meta.kind).startsWith("application_form"))
      .map(a => a.meta.kind), ["application_form_resubmitted", "application_form"]);

    const open = await openLink(client, ORG, positionId, USER);
    const publicInput = { ...input, answers: { ...input.answers, full_name: "Amita Rao", email: "amita@example.com", phone: "9876522346" } };
    const publicSubmission = await submitApplication(client, open.token, publicInput, storage);
    assert.equal((await publicForm(client, open.token))?.editResponse, undefined);
    assert.equal((await publicForm(client, open.token, false, first.applicationId))?.editResponse, undefined);
    assert.equal((await publicForm(client, open.token, false, publicSubmission.responseKey))?.editResponse?.answers.email, "amita@example.com");
    await assert.rejects(submitApplication(client, open.token, { ...publicInput, revision: publicSubmission.applicationId }, storage), { status: 409 });
    const publicEdit = await submitApplication(client, open.token, {
      ...publicInput, resume: null, responseKey: publicSubmission.responseKey, revision: publicSubmission.applicationId,
      answers: { ...publicInput.answers, city: "Delhi" },
    }, storage);
    assert.equal(publicEdit.responseKey, publicSubmission.responseKey);
    assert.equal((await publicForm(client, open.token, false, publicSubmission.responseKey))?.editResponse?.answers.city, "Delhi");
  });

  it("queues a bulk send, sends each message once, and skips the blacklisted and those without a number", async () => {
    const ok = await add({ fullName: "Neha Kulkarni", phone: "9876533333", email: "neha@example.com" });
    const noPhone = await add({ fullName: "Ravi Iyer", email: "ravi@example.com" });
    const blocked = await add({ fullName: "Karan Mehta", phone: "9876544444" });
    await setBlacklist(client, ORG, ME, blocked.candidateId, { reason: "asked_not_to_contact" });

    await assert.rejects(createCampaign(client, ORG, ME, { applicationIds: [ok.id] }), /Pick a WhatsApp template/);
    await assert.rejects(createCampaign(client, ORG, ME, { applicationIds: [ok.id], emailTemplateId: "email_job_opening" }), /Connect Zoho Mail/);
    const preview = await previewCampaign(client, ORG, { applicationIds: [ok.id], whatsappTemplateId: "wa_job_opening" });
    assert.deepEqual(preview.gaps, ["role", "location"], "no position: the role and location are missing");

    assert.equal(positionDesignation({ title: "Intern", department: "Tech" }), "Intern - Tech");
    assert.equal(positionDesignation({ title: "Intern - HR", department: "HR" }), "Intern - HR");
    const c = await createCampaign(client, ORG, ME, { applicationIds: [ok.id, noPhone.id, blocked.id, ok.id], positionId, whatsappTemplateId: "wa_job_opening", edits: { fields: { location: "Mumbai office" } } });
    assert.deepEqual([c.status, c.total, c.counts.queued], ["queued", 3, 3], "one row per person");
    whatsapp.length = 0;
    // Two batches at the same moment: each message is claimed once.
    const [x, y] = await Promise.all([processCampaign(client, ORG, c.id, senders), processCampaign(client, ORG, c.id, senders)]);
    assert.equal(x.processed + y.processed, 3);
    assert.equal(whatsapp.length, 1, "only Neha is messaged, once");
    const [first] = whatsapp;
    assert.equal(first.phone, "919876533333");
    assert.equal(first.campaignName, "hr_candidate_job_opening_v2");
    assert.deepEqual(first.templateParams.slice(0, 3), ["Neha", "Senior Graphic Designer", "Mumbai"]);
    assert.match(first.templateParams[3], /\/apply\/[A-Za-z0-9_-]{32}$/, "her own application link");
    const after1 = await getCampaign(client, ORG, c.id);
    assert.deepEqual([after1.status, after1.counts.sent, after1.counts.skipped], ["done", 1, 2]);
    const sends = await campaignSends(client, ORG, c.id);
    assert.ok(sends.some((s) => s.name === "Karan Mehta" && /Blacklisted/.test(s.reason ?? "")));
    assert.ok(sends.some((s) => s.name === "Ravi Iyer" && /mobile number/.test(s.reason ?? "")));
    assert.ok((await listActions(client, ORG, ok.candidateId)).some((a) => a.action === "outreach_sent" && a.meta.kind === "campaign"));
    assert.equal((await processCampaign(client, ORG, c.id, senders)).processed, 0, "nothing goes twice");
    assert.equal(whatsapp.length, 1);
    // The link sent is the one her form opens.
    const token = first.templateParams[3].split("/apply/")[1];
    assert.equal((await publicForm(client, token))?.firstName, "Neha");
    await db.exec("create table if not exists notifications(id uuid,organization_id uuid,property_id uuid,user_id uuid,notification_type text,title text,message text,deep_link text); alter table candidates add column if not exists do_not_contact_at timestamptz");
    const due = await db.query<{three_hours:boolean}>("select l.followup_due_at=s.sent_at+interval '3 hours' as three_hours from recruitment_application_links l join recruitment_outreach_sends s on s.link_id=l.id where l.token=$1",[token]);
    assert.equal(due.rows[0]?.three_hours,true);
    const notify = async () => (await db.query<{count:number}>("select recruitment_notify_unanswered_applications() as count")).rows[0].count;
    assert.equal(await notify(),0);
    await db.query("update recruitment_application_links set followup_due_at=now()-interval '1 second' where token=$1",[token]);
    assert.equal(await notify(),1);
    assert.equal(await notify(),0);
    assert.equal((await db.query<{user_id:string}>("select user_id from notifications where title='Job application awaiting a response'")).rows[0].user_id,USER);
    await db.query("update recruitment_application_links set submitted_at=now(),followup_due_at=now()-interval '1 day' where token=$1",[token]);
    assert.equal(await notify(),0);
  });

  it("offers both channels for selection and rejection and respects stage configuration", () => {
    const options = (key: string, configured = "email_rejection") => stageNotification(findStage(DEFAULT_STAGES, key)!, true, configured);
    assert.deepEqual(options("l1_select"), { whatsapp: true, emailTemplateId: "email_selection" });
    assert.deepEqual(options("director_pending"), { whatsapp: true, emailTemplateId: "email_selection" });
    assert.deepEqual(options("final_reject", "email_custom_rejection"), { whatsapp: true, emailTemplateId: "email_custom_rejection" });
    assert.deepEqual(options("final_reject", ""), { whatsapp: true, emailTemplateId: null });
    assert.equal(options("sourced"), null);
  });

  it("sends a selection email from the connected mailbox and blocks an outdated decision", async () => {
    const record = await add({ fullName: "Meera Nair", email: "meera@example.com" });
    await addMembers(client, ORG, ME, positionId, [record.id]);
    await db.query("update candidate_position_members set stage='screening_pending' where organization_id=$1 and position_id=$2 and application_id=$3",[ORG,positionId,record.id]);
    const member = (await listMembers(client, ORG, positionId)).find(m => m.candidateId === record.candidateId)!;
    await completeScreeningReview(client, ORG, ME, member.id, { note: "Screened", currentAnnualCtc: null, expectedAnnualCtc: null });
    await moveMember(client, ORG, ME, positionId, member.id, "final_select", null);
    await db.exec(readFileSync("supabase/migrations/20261122000002_recruitment_mail.sql", "utf8"));
    await db.exec(readFileSync("supabase/migrations/20261122000003_recruitment_email.sql", "utf8"));
    await db.query("insert into public.candidate_resume_mail_connections (organization_id, address, addresses, refresh_token_enc, dc, can_send) values ($1, 'hr@example.com', array['hr@example.com'], 'mock', 'in', true)", [ORG]);
    const input = { applicationIds: [record.id], positionId, emailTemplateId: "email_selection" };
    await assert.rejects(createCampaign(client, ORG, ME, { ...input, expectedStage: "l1_select" }), /stage changed/);
    const campaign = await createCampaign(client, ORG, ME, { ...input, expectedStage: "final_select", edits: { email: { subject: "Next steps", body: "Hi {{first_name}}, the {{role}} interview is next." } } });
    const sent: string[] = [];
    await processCampaign(client, ORG, campaign.id, { ...senders, async email(message) {
      sent.push(message.body);
      return { messageId: "mock-mail-1", threadId: null, from: "hr@example.com" };
    } });
    assert.deepEqual(campaign.channels, ["email"]);
    assert.equal((await getCampaign(client, ORG, campaign.id)).counts.sent, 1);
    assert.equal(sent[0], "Hi Meera, the Senior Graphic Designer interview is next.");
  });

  it("backfills approved requests, ranks above 80, and separates first sends, resends and reruns", async () => {
    const profile = {role:'Designer', location:'Mumbai', totalExpMonths:6};
    const filters = parseFilters({locations:['Mumbai'], expMin:0, expMax:1, keywords:[{text:'Designer',required:true}]});
    const jd = 'Design digital assets and prepare print layouts.';
    await db.query('update candidate_positions set filters=$2,jd_text=$3 where id=$1',[positionId,JSON.stringify(filters),jd]);
    const a1 = await add({ ...profile, fullName: "Meera Joshi", phone: "9876555555", email:"meera@example.test" });
    const big = await createCampaign(client, ORG, ME, { applicationIds: [a1.id], positionId, whatsappTemplateId: "wa_job_opening" });
    const stopped = await cancelCampaign(client, ORG, big.id);
    assert.deepEqual([stopped.status, stopped.counts.skipped], ["cancelled", 1]);

    const req='00000000-0000-0000-0000-0000000000c1';
    await db.query("insert into recruitment_requisitions(id,organization_id,role_title,position_id,status) values($1,$2,'Senior Graphic Designer',$3,'approved')",[req,ORG,positionId]);
    await db.exec(readFileSync('supabase/migrations/20261206000009_recruitment_match_jobs.sql','utf8'));
    await db.exec(readFileSync('supabase/migrations/20261207000002_recruitment_shortlist.sql','utf8'));
    const outside = await add({...profile,location:'Delhi',fullName:'Different City',phone:'9876555550'});
    await add({...profile,role:'Accountant',fullName:'Different Skill',phone:'9876555551'});
    await add({...profile,totalExpMonths:36,fullName:'Different Experience',phone:'9876555552'});
    await db.query('insert into recruitment_match_candidates(requisition_id,candidate_id,application_id,score,reviewed) values($1,$2,$3,99,true)',[req,outside.candidateId,outside.id]);
    await db.exec(readFileSync('supabase/migrations/20261130000003_recruitment_search_performance.sql','utf8'));
    await db.exec(readFileSync('supabase/migrations/20261207000004_recruitment_filtered_matches.sql','utf8'));
    await db.exec(readFileSync('supabase/migrations/20261207000008_recruitment_position_matches.sql','utf8'));
    const {rankMatchBatch,sendRequestMatches,matchOverview,restartRequestMatches}=await import('../../backend/lib/candidates/request-matches');
    const overview = () => matchOverview(client, ORG, req, 0);
    assert.equal((await overview()).job?.status, 'queued');
    await assert.rejects(matchOverview(client, USER, req, 0), /not found/);
    const boundary = await add({...profile,fullName:'Boundary Candidate',phone:'9876555554'});
    await assert.rejects(sendRequestMatches(client,ORG,req,ME),/Matching must start/);
    const unlinked = '00000000-0000-0000-0000-0000000000c2';
    await db.query("insert into recruitment_requisitions(id,organization_id,role_title,raised_by,status) values($1,$2,'Office Coordinator',$3,'approved')",[unlinked,ORG,USER]);
    await db.query("update recruitment_match_jobs set next_run=now() where requisition_id=$1",[unlinked]);
    assert.equal(await rankMatchBatch(client,unlinked),true,'opening an approved position recovers in the background');
    assert.ok((await db.query<{position_id:string}>('select position_id from recruitment_match_jobs where requisition_id=$1',[unlinked])).rows[0].position_id);
    const before=whatsapp.length;
    assert.equal((await overview()).total,0,'old unfiltered scores are cleared');
    const scored:string[]=[];
    const rank:typeof import('../../backend/lib/candidates/rerank').rerank=async(query,_spec,records)=>{
      assert.ok(query.includes(jd));
      scored.push(...records.map(r=>r.id));
      return {model:'test',aiRanked:true,results:records.map((record,i)=>({rank:i+1,record,matchPercent:record.id===a1.id?92:record.id===boundary.id?80:79,criteria:[],reasons:[],missing:[],summary:''}))};
    };
    const unavailable = { ...client, rpc:(name:string,args:Record<string,unknown>) => name==='recruitment_prepare_filtered_matches'
      ? Promise.resolve({error:{message:'Test filter service unavailable'}}) : client.rpc(name,args) } as unknown as SupabaseClient;
    assert.equal(await rankMatchBatch(unavailable,req,rank),false);
    assert.equal((await overview()).job?.status,'queued','a failed filter read is retried, not marked complete');
    assert.deepEqual(scored,[]);
    await db.query('update recruitment_match_jobs set next_run=now() where requisition_id=$1',[req]);
    assert.ok(await rankMatchBatch(client,req,rank));
    const search = await filterRecords(client,ORG,filters,1,100,undefined,true);
    assert.deepEqual(scored.sort(),search.records.map(r=>r.id).sort(),'AI sees only the same people as the filtered Search tab');
    assert.deepEqual(scored,[a1.id,boundary.id].sort());
    assert.equal(whatsapp.length,before);
    assert.equal((await db.query('select id from recruitment_outreach_campaigns where requisition_id=$1',[req])).rows.length,0);
    const initial = await overview();
    assert.deepEqual(initial.progress,{reviewed:2,total:2});
    const shared = await client.rpc('recruitment_matches_for_jd',{p_org:ORG,p_text:jd.toUpperCase().replaceAll(' ','  \n')});
    assert.equal(shared.data[0].request_id,req);
    assert.deepEqual((await client.rpc('recruitment_matches_for_jd',{p_org:USER,p_text:jd})).data,[]);
    assert.equal(initial.rows[0].applicationId,a1.id);
    assert.equal(initial.total, 1);
    assert.equal(initial.unsent, 1);
    assert.equal(initial.rows[0].score, 92);
    await assert.rejects(sendRequestMatches(client,ORG,req,ME,{candidateId:boundary.candidateId,revision:initial.job!.revision}), /No eligible/);
    const [id,retry]=await Promise.all([sendRequestMatches(client,ORG,req,ME),sendRequestMatches(client,ORG,req,ME)]);
    assert.equal(id,retry);
    assert.deepEqual((await campaignSends(client,ORG,id)).map(s=>[s.candidateId,s.status]),[[a1.candidateId,'queued']]);
    await processCampaign(client,ORG,id,senders);
    await processCampaign(client,ORG,id,senders);
    assert.equal(whatsapp.length,before+1);
    const sent = await overview();
    assert.equal(sent.rows[0].deliveries.whatsapp?.status, 'sent');
    const resend = {resend:true,candidateId:a1.candidateId,revision:sent.job!.revision};
    const attempts = await Promise.allSettled([sendRequestMatches(client,ORG,req,ME,resend),sendRequestMatches(client,ORG,req,ME,resend)]);
    assert.equal(attempts.filter(r=>r.status==='fulfilled').length,1);
    const campaign = attempts.find(r=>r.status==='fulfilled')!.value;
    assert.equal((await overview()).resendable,0,'a queued delivery cannot be resent');
    await processCampaign(client,ORG,campaign,senders);
    assert.equal(whatsapp.length,before+2);
    assert.deepEqual(whatsapp.at(-1)?.templateParams,whatsapp.at(-2)?.templateParams,'resend reuses the personal link');
    const both = await matchOverview(client,ORG,req,0,'both');
    assert.equal(both.unsent,1,'a WhatsApp recipient can still receive the email');
    const mail = await sendRequestMatches(client,ORG,req,ME,{revision:both.job!.revision,channel:'both'});
    assert.deepEqual((await campaignSends(client,ORG,mail)).map(s=>s.channel),['email']);
    const emailBodies:string[]=[];
    await processCampaign(client,ORG,mail,{...senders,async email(message) {
      emailBodies.push(message.body); return {messageId:'match-email',threadId:null,from:'hr@example.com'};
    }});
    assert.ok(emailBodies[0].includes(whatsapp.at(-1)!.templateParams.at(-1)!),'both channels use the same application link');
    const emailOnly = await matchOverview(client,ORG,req,0,'email');
    assert.equal(emailOnly.rows[0].deliveries.email?.status,'sent');
    const emailAgain = await sendRequestMatches(client,ORG,req,ME,{revision:emailOnly.job!.revision,channel:'email',resend:true,candidateId:a1.candidateId});
    assert.deepEqual((await campaignSends(client,ORG,emailAgain)).map(s=>s.channel),['email']);
    const added = await add({...profile,fullName:'New Applicant',phone:'9876555553'});
    await restartRequestMatches(client,ORG,req,(await overview()).job!.revision);
    assert.equal((await overview()).job?.status,'queued');
    await assert.rejects(sendRequestMatches(client,ORG,req,ME),/Matching must start/);
    const rerank: typeof rank = async(q,spec,records,n) => {
      const result = await rank(q,spec,records,n);
      return {...result,results:result.results.map(hit=>({...hit,matchPercent:hit.record.id===added.id?81:hit.record.id===a1.id?95:80}))};
    };
    await rankMatchBatch(client,req,rerank);
    const refreshed = await overview();
    assert.deepEqual(refreshed.rows.map(r=>[r.id,r.score,r.deliveries.whatsapp?.status]),[[a1.candidateId,95,'sent'],[added.candidateId,81,null]]);
    assert.equal(whatsapp.length,before+2,'reranking alone sends nothing');
    const newCampaign = await sendRequestMatches(client,ORG,req,ME,{revision:refreshed.job!.revision});
    assert.deepEqual((await campaignSends(client,ORG,newCampaign)).map(s=>s.candidateId),[added.candidateId]);
    await client.from('candidates').update({do_not_contact_at:new Date().toISOString()}).eq('id',a1.candidateId);
    assert.deepEqual((await overview()).rows.map(r=>r.id),[added.candidateId]);
    await assert.rejects(sendRequestMatches(client,ORG,req,ME,{resend:true,revision:(await overview()).job!.revision}),/No eligible/);
    for(let n=0;n<9;n++) await add({...profile,fullName:'Partial Match '+n,phone:'987655556'+n,email:'match'+n+'@example.test'});
    await restartRequestMatches(client,ORG,req,(await overview()).job!.revision);
    const strong: typeof rank = async (q,s,records,n) => {
      const result=await rank(q,s,records,n);
      return {...result,results:result.results.map(hit=>({...hit,matchPercent:91}))};
    };
    await rankMatchBatch(client,req,strong);
    const partial=await matchOverview(client,ORG,req,0,'both');
    assert.equal(partial.job!.status,'ranking');
    assert.deepEqual(partial.progress,{reviewed:8,total:11});
    const early=partial.rows.find(r=>r.unsent && !r.deliveries.whatsapp?.status)!;
    const partialSend=await sendRequestMatches(client,ORG,req,ME,{channel:'both',candidateId:early.id,revision:partial.job!.revision});
    assert.deepEqual((await campaignSends(client,ORG,partialSend)).map(s=>s.channel).sort(),['email','whatsapp']);
    assert.equal((await overview()).job!.status,'ranking','sending preserves the unfinished job');
    await rankMatchBatch(client,req,strong);
    assert.deepEqual((await overview()).progress,{reviewed:11,total:11});
    await db.query('update candidate_positions set filters=$2 where id=$1',[positionId,JSON.stringify({...filters,locations:['Atlantis']})]);
    assert.equal((await overview()).job!.status,'queued','an edited JD or filter invalidates the old scores immediately');
    assert.equal((await overview()).total,0);
    await rankMatchBatch(client,req,async()=>{throw new Error('AI should never run for an empty pool');});
    assert.equal((await overview()).job!.status,'ready');
    assert.deepEqual((await overview()).progress,{reviewed:0,total:0});
    await db.query("update candidate_positions set status='closed' where id=$1",[positionId]);
    await assert.rejects(restartRequestMatches(client,ORG,req,(await overview()).job!.revision),/open position/);
    await db.query("update candidate_positions set status='open' where id=$1",[positionId]);

  });
  it("ranks a standalone position on demand and sends only to selected matches above 80", async () => {
    const { matchOverview, rankMatchBatch, restartRequestMatches, sendRequestMatches } = await import("../../backend/lib/candidates/request-matches");
    const { id } = await createPosition(client, ORG, ME, { title: "Lighting Specialist", location: "Pune" });
    const applicant = { role: "Lighting Specialist", location: "Pune" };
    const pick = await add({ ...applicant, fullName: "Selected Applicant", phone: "9876523101" });
    const boundary = await add({ ...applicant, fullName: "Boundary Applicant", phone: "9876523102" });
    const other = await add({ ...applicant, fullName: "Other Match", phone: "9876523103" });
    const read = () => matchOverview(client, ORG, id, 0);
    assert.equal((await read()).job, null);
    await assert.rejects(restartRequestMatches(client, USER, id, null), /open position/);
    await restartRequestMatches(client, ORG, id, null);
    const legacyClaim = await client.rpc("recruitment_claim_filtered_matches", { p_lease: USER, p_request: id });
    assert.deepEqual(legacyClaim.data, [], "older workers only claim requisition jobs");
    await rankMatchBatch(client, id, async (_query, _spec, records) => ({
      aiRanked: true, model: "test", results: records.map((record, i) => ({
        rank: i + 1, record, matchPercent: record.id === boundary.id ? 80 : 81, criteria: [], reasons: [], missing: [], summary: "",
      })),
    }));
    const shortlist = await read();
    assert.deepEqual(shortlist.rows.map(row => row.id).sort(), [pick.candidateId, other.candidateId].sort());
    assert.equal(shortlist.unsent, 2);
    assert.equal((await db.query("select id from recruitment_outreach_campaigns where position_id=$1", [id])).rows.length, 0);
    const revision = shortlist.job!.revision;
    await assert.rejects(sendRequestMatches(client, ORG, id, ME, { candidateId: boundary.candidateId, revision }), /No eligible/);
    const campaign = await sendRequestMatches(client, ORG, id, ME, { candidateId: pick.candidateId, revision });
    assert.deepEqual((await campaignSends(client, ORG, campaign)).map(row => [row.candidateId, row.channel]), [[pick.candidateId, "whatsapp"]]);
    const details = await getCampaign(client, ORG, campaign);
    assert.equal(details.positionId, id);
    assert.equal(details.requisitionId, null);
    await processCampaign(client, ORG, campaign, senders);
    assert.equal((await read()).rows.find(row => row.id === pick.candidateId)?.deliveries.whatsapp?.status, "sent");
    await assert.rejects(sendRequestMatches(client, ORG, id, ME, { candidateId: pick.candidateId }), /No eligible/);
    await db.query("update candidate_positions set status='closed' where id=$1", [id]);
    await assert.rejects(sendRequestMatches(client, ORG, id, ME, { candidateId: other.candidateId }), /open position/);
  });
  it("pages a large search in SQL and queues every matching person exactly once", async () => {
    await db.exec("do $$ begin if not exists(select 1 from pg_roles where rolname='service_role') then create role service_role; end if; end $$");
    await db.exec(readFileSync("supabase/migrations/20261130000003_recruitment_search_performance.sql", "utf8"));
    // Seed synthetic profiles without running identity intake for each fixture.
    await db.exec("begin; set local session_replication_role = replica");
    try {
      await db.query(`insert into candidates (id, organization_id, full_name, email, email_key)
        select md5('bulk-match-' || n)::uuid, $1, 'Bulk applicant ' || n, 'bulk' || n || '@example.test', 'bulk' || n || '@example.test'
        from generate_series(1, 1023) n`, [ORG]);
      await db.query(`insert into candidate_applications (organization_id, candidate_id, role, status)
        select $1::uuid, md5('bulk-match-' || n)::uuid, 'MEP, HVAC', 'new' from generate_series(1, 1023) n
        union all select $1::uuid, md5('bulk-match-1')::uuid, 'MEP, HVAC', 'new'`, [ORG]);
      await db.exec("commit");
    } catch (error) { await db.exec("rollback"); throw error; }
    // These 600 uploads predate the search migration. Their application role is different.
    await db.query(`insert into candidate_resume_files
      (organization_id, candidate_id, sha256, file_name, file_type, file_size, storage_path, status, sourced_role)
      select $1, md5('bulk-match-' || n)::uuid, repeat(md5(n::text), 2), 'resume.pdf', 'pdf', 1, 'fixtures/' || n,
        'ready', 'BMS Operator' from generate_series(1, 600) n`, [ORG]);
    await db.exec(readFileSync("supabase/migrations/20261214000003_resume_designation_search.sql", "utf8"));
    assert.ok((await topOptions(client, ORG, "resumeSourcedRole")).some(option => option.text === "BMS Operator"));
    const suggested = await filterOptions(client, ORG, "resumeSourcedRole", "bms");
    assert.equal(Number(suggested[0].count), 600);
    const sourced = await filterRecords(client, ORG, parseFilters({ resumeSourcedRole: suggested[0].text }), 30, 20, undefined, true);
    assert.equal(sourced.total, 600);
    assert.equal(sourced.records.length, 20);
    const filters = parseFilters({ roles: ["MEP, HVAC"], keywords: [{ text: "HVAC", required: true, alts: ["VRF"] }], sort: "name" });
    const stats: string[] = [];
    const traced = { ...client, rpc: async (name: string, args: Record<string, unknown>) => {
      const result = await client.rpc(name, args);
      if (!result.error) stats.push(name);
      return result;
    } } as unknown as SupabaseClient;
    const first = await filterRecords(traced, ORG, filters, 1, 20, undefined, true);
    const second = await filterRecords(traced, ORG, filters, 2, 20, undefined, true);
    assert.equal(stats.filter(name => name === "recruitment_candidate_page").length, 2);
    assert.deepEqual([first.total, first.records.length, second.records.length], [1023, 20, 20]);
    assert.equal(new Set([...first.records, ...second.records].map(p => p.candidateId)).size, 40);
    assert.equal((await listRecords(client, ORG, { q: "Bulk applicant", distinctCandidates: true, pageSize: 20 })).total, 1023);
    assert.equal((await resumeFieldAvailability(traced, ORG)).applied, true);
    assert.ok((await listPositions(traced, ORG)).some(p => p.id === positionId));
    assert.ok(stats.includes("recruitment_filter_field_counts"));
    assert.ok(stats.includes("recruitment_position_activity"));

    const body = { search: { filters, total: first.total, requestId: "00000000-0000-0000-0000-0000000000cd" }, positionId, whatsappTemplateId: "wa_job_opening" };
    assert.equal((await previewCampaign(client, ORG, body)).recipients, 1023);
    await assert.rejects(createCampaign(client, ORG, ME, { ...body, search: { ...body.search, total: 20 } }), /match count changed/);
    const campaign = await createCampaign(client, ORG, ME, body);
    assert.equal(campaign.counts.queued, 1023);
    assert.equal((await createCampaign(client, ORG, ME, body)).id, campaign.id);
    const { rows } = await db.query<{ count: number }>("select count(*)::int from recruitment_outreach_sends where campaign_id = $1", [campaign.id]);
    assert.equal(rows[0].count, 1023);
  });
});
import { completeScreeningReview } from "../../backend/lib/candidates/screening-review";
