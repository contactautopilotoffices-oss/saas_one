/**
 * Ranking against a JD (owner 2026-12-16, after the Legal Executive test): the JD read into a checklist, each
 * requirement checked with evidence on the full resume, the score computed in code, nearby areas counted as the city,
 * starred keywords made soft, and the best candidates compared with each other at the end.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { EMPTY_FILTERS, relaxStarred } from "../../backend/lib/candidates/filters";
import type { JsonCaller } from "../../backend/lib/candidates/models";
import { placeScore } from "../../backend/lib/candidates/places";
import {
  CHECK_JSON_SCHEMA, CHECK_SYSTEM, CHECKLIST_SYSTEM, checkFindings, ChecklistSchema, checkUserPrompt, compareFinalists, experienceScore,
  extractChecklist, jdFit, parseCheckReply, recordLine, requirementScore, rerank, scrubResume,
} from "../../backend/lib/candidates/rerank";
import type { CandidateRecord, JobChecklist, SearchResult } from "../../backend/lib/candidates/types";
import { applyFinalOrder } from "../../frontend/components/candidates/ranked";

const CHECKLIST: JobChecklist = {
  requirements: [
    { id: "r1", text: "Drafting leave and licence agreements", must: true },
    { id: "r2", text: "Property title due diligence", must: true },
    { id: "r3", text: "Knowledge of RERA", must: false },
  ],
  minYears: 1,
  maxYears: 4,
  experienceIn: "legal work",
};

function record(overrides: Partial<CandidateRecord> = {}): CandidateRecord {
  return {
    id: "a", candidateId: "p1", sheetId: "s1", sheetName: "Legal.xlsx", sourceRow: 2, fullName: "Asha Rane", email: null, phone: null,
    currentOrganization: "Realty Co", currentDesignation: "Legal Associate", location: "Mumbai", totalExpMonths: 228, role: "Legal Executive (HO)",
    candidateSource: null, sourcingDate: null, relevantExpMonths: null, noticePeriodDays: null, currentInhand: null, expectedInhand: null,
    remark: null, status: "new", indexed: true, createdAt: "2026-12-16T00:00:00Z", updatedAt: "2026-12-16T00:00:00Z", deletedAt: null,
    ...overrides,
  };
}

const fixed = (reply: unknown): JsonCaller => async () => ({ text: JSON.stringify(reply), model: "test-model" });
const down: JsonCaller = async () => { throw new Error("no model"); };
const spec = { summary: "", must: {}, prefer: { locations: ["Lower Parel", "Mumbai"] }, keywords: [] };

describe("places: an area of the city counts as the city", () => {
  it("scores the same city, its areas, its metro and elsewhere", () => {
    const office = ["Lower Parel", "Mumbai"];
    assert.equal(placeScore("Mumbai", office), 100);
    assert.equal(placeScore("Kandivali (West), Maharashtra", office), 100);
    assert.equal(placeScore("Dombivli, Thane", office), 75);
    assert.equal(placeScore("Vashi", office), 75);
    assert.equal(placeScore("Jaipur, Rajasthan", office), 0);
    assert.equal(placeScore("Gurgaon", ["Gurugram"]), 100);
    assert.equal(placeScore("Noida", ["Delhi"]), 75);
    // Whole words only: Kharghar is not Khar.
    assert.equal(placeScore("Kharghar", ["Khar"]), 75);
    assert.equal(placeScore("Pune", office), 0);
  });
});

describe("checklist scoring, done in code", () => {
  it("weights musts three times, partly as half, unchecked as no", () => {
    assert.equal(requirementScore(CHECKLIST, [{ req: "r1", met: "yes", evidence: "x" }, { req: "r2", met: "yes", evidence: "y" }, { req: "r3", met: "yes", evidence: "z" }]), 100);
    assert.equal(requirementScore(CHECKLIST, [{ req: "r1", met: "yes", evidence: "x" }]), 43);
    assert.equal(requirementScore(CHECKLIST, [{ req: "r1", met: "partly", evidence: "x" }, { req: "r2", met: "no", evidence: "" }, { req: "r3", met: "yes", evidence: "z" }]), 36);
  });

  it("scores relevant years against the JD's range, not total years", () => {
    assert.equal(experienceScore(3, 1, 4), 100);
    assert.equal(experienceScore(0.5, 1, 4), 50);
    assert.equal(experienceScore(6, 1, 4), 70);
    assert.equal(experienceScore(19, 1, 4), 40);
    assert.equal(experienceScore(null, 1, 4), 40);
    assert.equal(experienceScore(5, null, null), undefined);
  });

  it("lists every requirement: met ones with their quote, the rest under Check, musts first", () => {
    const { reasons, missing } = checkFindings(CHECKLIST, [
      { req: "r3", met: "partly", evidence: "RERA complaints" }, { req: "r1", met: "yes", evidence: "drafted leave and licence deeds" }, { req: "r2", met: "no", evidence: "" },
    ]);
    assert.deepEqual(reasons, ["Must · Drafting leave and licence agreements: “drafted leave and licence deeds”", "Partly · Knowledge of RERA: “RERA complaints”"]);
    assert.deepEqual(missing, ["Must · Property title due diligence: not shown in the resume"]);
    const many: JobChecklist = { ...CHECKLIST, requirements: Array.from({ length: 8 }, (_, i) => ({ id: `r${i + 1}`, text: `Duty ${i + 1}`, must: i < 6 })) };
    const all = checkFindings(many, many.requirements.slice(0, 5).map((r) => ({ req: r.id, met: "yes" as const, evidence: "x" })));
    assert.equal(all.reasons.length, 5, "no cap of 3");
    assert.deepEqual(all.missing, ["Must · Duty 6: not shown in the resume", "Preferred · Duty 7: not shown in the resume", "Preferred · Duty 8: not shown in the resume"]);
  });

  it("reads a check reply, dropping unknown ids and empty entries", () => {
    const map = parseCheckReply(JSON.stringify({ ranking: [
      { id: "c1", checks: [{ req: "r1", met: "yes", evidence: "x" }], relevant_years: 2, summary: "ok" },
      { id: "c2", checks: [], relevant_years: null, summary: "" },
      { id: "c9", checks: [{ req: "r1", met: "yes", evidence: "x" }], relevant_years: 1, summary: "" },
      { id: "c3", checks: [{ req: "r1", met: "maybe", evidence: 5 }], relevant_years: "n/a", summary: "x" },
    ] }), new Set(["c1", "c2", "c3"]));
    assert.deepEqual([...map.keys()], ["c1", "c3"]);
    assert.deepEqual(map.get("c3")!.checks[0], { req: "r1", met: "no", evidence: "" });
    assert.equal(map.get("c3")!.relevant_years, null);
  });
});

describe("the JD checklist", () => {
  it("numbers the requirements, caps them and checks the range", async () => {
    const many = Array.from({ length: 11 }, (_, i) => ({ text: `Duty ${i + 1}`, must: i < 3 }));
    const list = await extractChecklist("JD", fixed({ requirements: many, min_years: 4, max_years: 2, experience_in: "" }));
    assert.ok(list);
    assert.equal(list.requirements.length, 8);
    assert.deepEqual(list.requirements[0], { id: "r1", text: "Duty 1", must: true });
    assert.equal(list.maxYears, null);
    assert.equal(list.experienceIn, "the kind of work this job is");
    assert.equal(await extractChecklist("JD", down), null);
    assert.ok(ChecklistSchema.safeParse(list).success);
    assert.equal(ChecklistSchema.safeParse({ ...list, requirements: [{ id: "x1", text: "a", must: true }] }).success, false);
  });

  it("keeps its prompts in the doctrine's shape", () => {
    for (const prompt of [CHECKLIST_SYSTEM, CHECK_SYSTEM]) {
      assert.match(prompt, /Do not skip any/);
      assert.match(prompt, /Example/);
    }
    assert.ok((CHECK_JSON_SCHEMA.properties as Record<string, unknown>).ranking);
    const user = checkUserPrompt("Legal Executive JD", CHECKLIST, ["c1 | location: Mumbai"]);
    assert.match(user, /r1 Drafting leave and licence agreements \(must\)/);
    assert.match(user, /r3 Knowledge of RERA \(preferred\)/);
    assert.match(user, /legal work \(the JD asks for 1-4 years\)/);
  });
});

describe("ranking against a JD", () => {
  it("gives the ranker the whole resume without the name or contacts", () => {
    const resume = scrubResume("Asha Rane | asha.rane@mail.com | +91 98765 43210\nLegal Associate (Jun 2022 - Dec 2024): drafted leave and licence agreements", "Asha Rane");
    assert.doesNotMatch(resume, /Asha|Rane|mail\.com|98765/);
    assert.match(resume, /Jun 2022 - Dec 2024/);
    assert.match(recordLine("c1", record(), resume), /\| resume: .*drafted leave and licence agreements$/);
    assert.ok(scrubResume("x".repeat(9000), "").length <= 3500);
  });

  it("scores from the checks, the relevant years and the location", async () => {
    const records = [record({ id: "a", location: "Jaipur" }), record({ id: "b" }), record({ id: "c", location: "Dombivli, Thane" })];
    const reply = { ranking: [
      { id: "c1", checks: [{ req: "r1", met: "yes", evidence: "drafted" }, { req: "r2", met: "yes", evidence: "title" }, { req: "r3", met: "no", evidence: "" }], relevant_years: 3, summary: "a" },
      { id: "c2", checks: [{ req: "r1", met: "yes", evidence: "drafted" }, { req: "r2", met: "yes", evidence: "title" }, { req: "r3", met: "no", evidence: "" }], relevant_years: 3, summary: "b" },
      { id: "c3", checks: [{ req: "r1", met: "partly", evidence: "vetted" }, { req: "r2", met: "no", evidence: "" }, { req: "r3", met: "no", evidence: "" }], relevant_years: 19, summary: "c" },
    ] };
    const seen: string[] = [];
    const caller: JsonCaller = async (req) => { seen.push(req.system, req.user); return { text: JSON.stringify(reply), model: "test-model" }; };
    const { results, aiRanked } = await rerank("JD text", spec, records, 3, caller, { checklist: CHECKLIST, jobText: "JD text", resumes: new Map([["b", "Legal Associate 2022-2025"]]) });
    assert.equal(aiRanked, true);
    assert.equal(seen[0], CHECK_SYSTEM);
    assert.match(seen[1], /resume: Legal Associate 2022-2025/);
    assert.deepEqual(results.map((r) => r.record.id), ["b", "a", "c"]);
    const b = results[0];
    assert.deepEqual(b.criteria.map((c) => [c.key, c.score]), [["requirements", 86], ["experience", 100], ["location", 100]]);
    assert.equal(b.matchPercent, 91);
    assert.equal(results[1].criteria.find((c) => c.key === "location")?.score, 0);
    assert.ok(b.reasons.includes("About 3 years of legal work (the JD asks 1–4)"));
    assert.equal(b.summary, "91% from JD requirements 86 at 65% weight (2 of 2 must-haves met; 0 of 1 preferred met), Experience 100 at 25% weight (about 3 years of legal work; the JD asks 1–4), Location 100 at 10% weight (Mumbai).");
    assert.match(results[2].summary, /JD requirements 21 at 65% weight \(0 of 2 must-haves met, 1 partly; 0 of 1 preferred met\), Experience 40 at 25% weight \(about 19 years of legal work; the JD asks 1–4\), Location 75 at 10% weight \(Dombivli, Thane\)\.$/);
    assert.deepEqual(results[2].missing, ["Must · Property title due diligence: not shown in the resume", "Preferred · Knowledge of RERA: not shown in the resume"]);
  });

  it("still scores role and domain when there is no checklist", async () => {
    const reply = { ranking: [{ id: "c1", role: 90, experience: 80, domain: 70, reasons: ["r"], missing: [], summary: "s" }] };
    const { results } = await rerank("q", spec, [record()], 1, fixed(reply));
    assert.deepEqual(results[0].criteria.map((c) => c.key), ["role", "experience", "domain", "location"]);
  });
});

describe("soft starred keywords", () => {
  it("joins the starred chips into one, so any of them is enough to be ranked", () => {
    const filters = { ...EMPTY_FILTERS, keywords: [
      { text: "Legal documentation", required: true, alts: ["Contract drafting"] },
      { text: "Commercial real estate", required: true, alts: ["Leasing", "contract drafting"] },
      { text: "MIS", required: false },
    ] };
    assert.deepEqual(relaxStarred(filters).keywords, [
      { text: "Legal documentation", required: true, alts: ["Contract drafting", "Commercial real estate", "Leasing"] },
      { text: "MIS", required: false },
    ]);
    const one = { ...EMPTY_FILTERS, keywords: [{ text: "Legal", required: true }] };
    assert.equal(relaxStarred(one), one);
  });
});

describe("the final comparison", () => {
  const finalists = ["x", "y", "z"].map((id, i) => ({ record: record({ id }), resume: null, score: 90 - i, reasons: [], missing: [] }));

  it("returns the record ids in the model's order and fills in what it left out", async () => {
    assert.deepEqual((await compareFinalists("JD", CHECKLIST, finalists, fixed({ order: ["c3", "c1", "c3", "c9", "c2"] })))?.order, ["z", "x", "y"]);
    const partial = await compareFinalists("JD", CHECKLIST, [...finalists, ...["p", "q"].map((id) => ({ ...finalists[0], record: record({ id }) }))], fixed({ order: ["c2", "c1", "c3", "c4"] }));
    assert.deepEqual(partial?.order, ["y", "x", "z", "p", "q"]);
    assert.equal(await compareFinalists("JD", CHECKLIST, finalists, fixed({ order: ["c2"] })), null);
    assert.equal(await compareFinalists("JD", CHECKLIST, finalists, down), null);
  });

  it("puts the compared ones on top and hands their scores out again best first", () => {
    const hit = (id: string, matchPercent: number | null, rank: number): SearchResult =>
      ({ rank, record: { id } as CandidateRecord, matchPercent, criteria: [], reasons: [], missing: [], summary: "" });
    const list = [hit("a", 90, 1), hit("b", 85, 2), hit("c", 80, 3), hit("d", 70, 4)];
    const out = applyFinalOrder(list, ["c", "a", "b", "zz"]);
    assert.deepEqual(out.map((r) => [r.record.id, r.matchPercent, r.rank]), [["c", 90, 1], ["a", 85, 2], ["b", 80, 3], ["d", 70, 4]]);
    assert.equal(applyFinalOrder(list, ["a"]), list);
  });
});

describe("jdFit (owner 2026-12-17: the card's boxes and the quick view's breakdown)", () => {
  it("lists every requirement in checklist order, an unchecked one as 'no' with no quote", () => {
    const fit = jdFit(CHECKLIST, [
      { req: "r2", met: "partly", evidence: " title searches " },
      { req: "r1", met: "yes", evidence: "drafted leave and license agreements" },
    ], 1.24, " Strong on drafting. ");
    assert.deepEqual(fit.checks.map((c) => [c.id, c.met, c.evidence, c.must]), [
      ["r1", "yes", "drafted leave and license agreements", true],
      ["r2", "partly", "title searches", true],
      ["r3", "no", "", false],
    ]);
    assert.equal(fit.relevantYears, 1.2);
    assert.equal(fit.verdict, "Strong on drafting.");
    assert.equal(fit.minYears, CHECKLIST.minYears);
  });

  it("drops the quote of a 'no' and keeps unknown years as null", () => {
    const fit = jdFit(CHECKLIST, [{ req: "r3", met: "no", evidence: "nothing" }], null, "");
    assert.equal(fit.checks[2].evidence, "");
    assert.equal(fit.relevantYears, null);
  });
});
