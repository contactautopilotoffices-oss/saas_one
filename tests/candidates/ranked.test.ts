/** "Rank with AI" on everyone (owner 2026-12-15): the groups the page gets back become one list. */
import assert from "node:assert/strict";
import { it } from "node:test";

import type { CandidateRecord, SearchResult } from "../../backend/lib/candidates/types";
import { likelyPosition, mergeRanked } from "../../frontend/components/candidates/ranked";

const hit = (id: string, matchPercent: number | null, rank = 1): SearchResult =>
  ({ rank, record: { id } as CandidateRecord, matchPercent, criteria: [], reasons: [], missing: [], summary: "" });

it("puts every group in one list, best match first, unscored last, the list's order breaking ties", () => {
  const groups: SearchResult[][] = [];
  groups[0] = [hit("a", 70), hit("b", 90), hit("c", null)];
  groups[2] = [hit("e", 90), hit("f", 95), hit("b", 10)]; // group 2 not back yet; "b" again after the list changed
  const merged = mergeRanked(groups);
  assert.deepEqual(merged.map(r => r.record.id), ["f", "b", "e", "a", "c"]);
  assert.deepEqual(merged.map(r => r.rank), [1, 2, 3, 4, 5]);
  assert.equal(merged[1].matchPercent, 90);
  assert.deepEqual(mergeRanked([]), []);
});

it("suggests the open position a search is for, and none when unsure (owner 2026-12-16: rank against the JD)", () => {
  const positions = [
    { id: "ops", title: "Assistant Manager - Operations" },
    { id: "legal", title: "Legal Executive - Non-litigation" },
    { id: "tech", title: "Senior Technical Executive", designation: "Technical Executive" },
  ];
  assert.equal(likelyPosition(positions, { resumeSourcedRole: "Legal Executive (HO)" }), "legal");
  assert.equal(likelyPosition(positions, { keywords: [{ text: "technical" }] }), "tech");
  // "Executive" alone is in two titles: too common to choose by.
  assert.equal(likelyPosition(positions, { role: "Executive" }), "");
  assert.equal(likelyPosition(positions, {}), "");
  assert.equal(likelyPosition([...positions, { id: "legal2", title: "Legal Counsel" }], { resumeSourcedRole: "Legal Executive (HO)" }), "");
});
