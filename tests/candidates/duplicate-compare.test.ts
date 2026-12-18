/** Which CV to keep for a second CV (owner 2026-12-17, the duplicate review redesign). */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { compareCvs, type CvSide } from "../../backend/lib/candidates/duplicate-compare";

const base: CvSide = {
  readable: true, phones: ["+91 98765 43210"], emails: ["asha@example.com"], fileDate: "2026-11-01T00:00:00Z",
  designation: "Facility Executive", company: "Regus", experienceMonths: 48, jobs: 2,
};
const side = (x: Partial<CvSide>): CvSide => ({ ...base, ...x });

describe("compareCvs", () => {
  it("keeps the old CV when the new file can't be read, and the new one when the old can't", () => {
    assert.equal(compareCvs(base, side({ readable: false })).suggestion, "old");
    assert.equal(compareCvs(side({ readable: false }), base).suggestion, "new");
  });

  it("asks HR to check when the phone or email changed, matching numbers by their last 10 digits", () => {
    const c = compareCvs(base, side({ phones: ["9000000001"] }));
    assert.deepEqual([c.suggestion, c.summary], ["check", "Different phone number"]);
    assert.equal(c.facts.find((f) => f.label === "Phone")?.changed, true);
    assert.equal(compareCvs(base, side({ phones: ["098765-43210"] })).suggestion, "new", "the same number written differently");
    assert.equal(compareCvs(base, side({ phones: [] })).suggestion, "new", "a CV with no phone is not a changed phone");
  });

  it("suggests the new CV when it adds jobs or experience, and the old one when it has less", () => {
    const more = compareCvs(base, side({ jobs: 3, experienceMonths: 54, designation: "Facility Manager", fileDate: "2026-12-01T00:00:00Z" }));
    assert.equal(more.suggestion, "new");
    assert.match(more.summary, /adds 1 job/);
    const less = compareCvs(base, side({ jobs: 1, experienceMonths: 30 }));
    assert.equal(less.suggestion, "old");
    assert.match(less.reason, /less in it/);
  });

  it("goes by the file date when the details say the same", () => {
    assert.equal(compareCvs(base, side({ fileDate: "2026-12-10T00:00:00Z" })).suggestion, "new");
    assert.equal(compareCvs(base, side({ fileDate: "2026-10-01T00:00:00Z" })).suggestion, "check");
    assert.equal(compareCvs(base, base).summary, "Much the same");
  });

  it("works without the model's details", () => {
    const bare = side({ designation: null, company: null, experienceMonths: null, jobs: null });
    const c = compareCvs(bare, side({ ...bare, fileDate: "2026-12-10T00:00:00Z" }));
    assert.equal(c.suggestion, "new");
    assert.deepEqual(c.facts.find((f) => f.label === "Jobs listed"), { label: "Jobs listed", old: "-", new: "-", changed: false });
  });
});
