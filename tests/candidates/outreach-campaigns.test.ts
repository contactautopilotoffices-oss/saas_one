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
  cancelCampaign, campaignSends, createAutoCampaign, createCampaign, getCampaign, previewCampaign, processCampaign, type CampaignSenders,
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

import { freshDb } from "./db-stub";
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
    await db.query("insert into public.organizations (id) values ($1)", [ORG]);
    await db.query("insert into auth.users (id) values ($1)", [USER]);
    await db.query("insert into public.users (id, full_name, email) values ($1, 'Roohi', 'roohi@example.com') on conflict do nothing", [USER]);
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
    assert.equal((await publicForm(client, open1.token))?.firstName, null);
    assert.equal(await publicForm(client, "x".repeat(32)), null, "an unknown link opens nothing");
  });

  it("turns a submitted form into a record in the position's pipeline, keeping the answers and the resume", async () => {
    const link = await openLink(client, ORG, positionId, USER);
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
      ["Vikram Shah", APPLICATION_SOURCE, "Senior Graphic Designer", 78, 85000, 30, "Mumbai"]);
    assert.equal(record.hasJobApplication, true);
    assert.ok((await listMembers(client, ORG, positionId)).some(m => m.candidateId === record.candidateId && m.record?.hasJobApplication), "the applicant is marked in the pipeline");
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
    assert.equal(first.campaignName, "hr_candidate_job_opening_v1");
    assert.deepEqual(first.templateParams.slice(0, 3), ["Neha", "Senior Graphic Designer", "Mumbai office"]);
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

  it("stops a send, and runs automatic outreach for an approved request within working hours", async () => {
    const a1 = await add({ fullName: "Meera Joshi", phone: "9876555555", location: "Mumbai" });
    const big = await createCampaign(client, ORG, ME, { applicationIds: [a1.id], positionId, whatsappTemplateId: "wa_job_opening" });
    const stopped = await cancelCampaign(client, ORG, big.id);
    assert.deepEqual([stopped.status, stopped.counts.skipped], ["cancelled", 1]);

    // Off: nothing happens.
    const req = { id: "00000000-0000-0000-0000-0000000000c1", positionId, location: "Mumbai", roleTitle: "Senior Graphic Designer" };
    assert.equal(await createAutoCampaign(client, ORG, req, WORKING()), null);
    const settings = (await loadRecruitmentConfig(client, ORG)).outreach;
    await saveOutreachSettings(client, ORG, { ...settings, auto: { ...settings.auto, enabled: true, emailTemplateId: null, skipContactedDays: 30, maxPerRequest: 2 } });
    await db.query("insert into public.recruitment_requisitions (id, organization_id, role_title, status) values ($1, $2, 'Senior Graphic Designer', 'approved')", [req.id, ORG]);
    const auto = await createAutoCampaign(client, ORG, req, WORKING());
    assert.ok(auto, "matches found");
    assert.equal(auto!.source, "auto");
    assert.ok(auto!.total <= 2, "capped per request");
    const picked = (await campaignSends(client, ORG, auto!.id)).map((s) => s.name);
    assert.ok(!picked.includes("Neha Kulkarni"), "messaged about a job lately: left out");
    assert.ok(!picked.includes("Karan Mehta"), "blacklisted: left out");
    assert.equal(await createAutoCampaign(client, ORG, req, WORKING()), null, "one automatic send per request");
    whatsapp.length = 0;
    assert.deepEqual(await processCampaign(client, ORG, auto!.id, { ...senders, now: NIGHT }), { processed: 0, done: false, waiting: "hours" }, "not at night");
    assert.equal(whatsapp.length, 0);
    await processCampaign(client, ORG, auto!.id, senders);
    assert.equal((await getCampaign(client, ORG, auto!.id)).status, "done");
  });
  it("pages a large search in SQL and queues every matching person exactly once", async () => {
    await db.exec("create role service_role");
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
