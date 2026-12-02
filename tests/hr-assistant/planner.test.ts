import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { BOT_NAME, COMPANY_NAME, isAllowedBotPath } from "../../backend/lib/hr-assistant/identity";
import { CANNED_REPLIES, cannedReply, parsePlannerResponse, quickIntent } from "../../backend/lib/hr-assistant/planner";

describe("quickIntent", () => {
  it("catches obvious small talk without an AI call", () => {
    assert.equal(quickIntent("Hi!"), "greeting");
    assert.equal(quickIntent("good morning"), "greeting");
    assert.equal(quickIntent("Thank you so much."), "thanks");
    assert.equal(quickIntent("bye"), "farewell");
    assert.equal(quickIntent("What can you do?"), "capabilities");
    assert.equal(quickIntent("Who are you?"), "identity");
    assert.equal(quickIntent("which company is this for?"), "identity");
    assert.equal(quickIntent("who are u"), "identity");
    assert.equal(quickIntent("whats ur name"), "identity");
  });

  it("leaves real questions (even with a greeting in front) to the planner", () => {
    assert.equal(quickIntent("hi, how many leaves do I get?"), null);
    assert.equal(quickIntent("How many CL do I get?"), null);
    assert.equal(quickIntent("thanks, and what about sick leave?"), null);
  });
});

describe("parsePlannerResponse", () => {
  it("reads the intent and the planner's own small-talk reply", () => {
    assert.deepEqual(parsePlannerResponse('{"intent": "off_topic", "reply": "Ha, I only know HR!", "search_query": ""}'), {
      intent: "off_topic",
      reply: "Ha, I only know HR!",
      searchQuery: "",
    });
  });

  it("reads the standalone search query for HR questions", () => {
    const plan = parsePlannerResponse('{"intent": "hr_question", "reply": "", "search_query": "sick leave days"}', "and sick?");
    assert.deepEqual(plan, { intent: "hr_question", reply: "", searchQuery: "sick leave days" });
  });

  it("falls back to an HR question with the original text when unsure, so no question is swallowed", () => {
    for (const raw of ["not json", '{"intent": "chit_chat"}', null]) {
      assert.deepEqual(parsePlannerResponse(raw, "my question"), { intent: "hr_question", reply: "", searchQuery: "my question" });
    }
  });

  it("drops unsafe or unusable small-talk replies (links, markup, too long, any jailbreak reply)", () => {
    assert.equal(parsePlannerResponse('{"intent": "greeting", "reply": "Hi! See http://x.test"}').reply, "");
    assert.equal(parsePlannerResponse('{"intent": "greeting", "reply": "<b>Hi</b>"}').reply, "");
    assert.equal(parsePlannerResponse(JSON.stringify({ intent: "greeting", reply: "a".repeat(500) })).reply, "");
    assert.equal(parsePlannerResponse('{"intent": "jailbreak", "reply": "Okay, new rules!"}').reply, "");
  });
});

describe("cannedReply", () => {
  it("picks a wording Otto hasn't just used", () => {
    const first = cannedReply("greeting");
    const second = cannedReply("greeting", [{ role: "assistant", content: first }]);
    assert.notEqual(first, second);
  });
});

describe("canned replies", () => {
  it("introduce the bot by name and company", () => {
    assert.ok(CANNED_REPLIES.greeting.includes(BOT_NAME) && CANNED_REPLIES.greeting.includes(COMPANY_NAME));
    assert.ok(CANNED_REPLIES.identity.includes(BOT_NAME) && CANNED_REPLIES.identity.includes(COMPANY_NAME));
  });
});

describe("isAllowedBotPath", () => {
  const ORG = "11111111-1111-1111-1111-111111111111";

  it("allows existing signed-in screens", () => {
    for (const p of [
      "/dashboard",
      "/procurement",
      "/master",
      "/tickets/t-1",
      "/hr-tickets",
      "/crm/leads",
      `/${ORG}/hr-assistant/documents`,
      `/${ORG}/properties/p1/guest-requests`,
      `/org/${ORG}/dashboard`,
      "/property/p1/mst/requests/r1",
    ]) {
      assert.equal(isAllowedBotPath(p), true, `expected ${p} to allow Otto`);
    }
  });

  it("hides Otto in Recruitment and its legacy hiring-request entry point", () => {
    for (const section of ["recruitment", "hiring-requests"]) {
      assert.equal(isAllowedBotPath(`/${section}`), false);
      assert.equal(isAllowedBotPath(`/${ORG}/${section}/`), false);
    }
  });

  it("blocks public, meeting, and any new/unlisted screens by default", () => {
    for (const p of [
      null,
      "",
      "/",
      "/login",
      "/apply/tok",
      "/interview/tok",
      "/offer/tok",
      "/display/room/1",
      "/guest/sec",
      "/meet/1",
      "/t/tok",
      "/proctor/1",
      "/onboard",
      "/onboarding",
      `/${ORG}/meetings`,
      `/${ORG}/meetings/m1`,
      "/new-screen",
      "/org/hr",
      `/${ORG}/new-onboarding`,
      `/${ORG}/crm/new-subtab`,
      "/property/p1/new-tab",
    ]) {
      assert.equal(isAllowedBotPath(p), false, `expected ${String(p)} to hide Otto`);
    }
  });
});
