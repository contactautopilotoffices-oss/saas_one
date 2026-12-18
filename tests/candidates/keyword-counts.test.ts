/**
 * The numbers beside suggested keywords (migration 20261214000006). They used to run one full search each, up to 20 at
 * once, and made the search HR was waiting for time out.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, describe, it } from "node:test";

import type { PGlite } from "@electric-sql/pglite";
import type { SupabaseClient } from "@supabase/supabase-js";

import { filterRecords, keywordCounts, parseFilters } from "../../backend/lib/candidates/filter-search";
import { createRecord } from "../../backend/lib/candidates/records";

import { freshDb } from "./db-stub";
import { pgliteSupabase } from "./pglite-supabase";

const ORG = "00000000-0000-0000-0000-00000000000a";
const OTHER_ORG = "00000000-0000-0000-0000-00000000000b";
const USER = "00000000-0000-0000-0000-000000000001";
const COUNTS_MIGRATION = readFileSync("supabase/migrations/20261214000006_recruitment_keyword_counts.sql", "utf8");

describe("keyword counts", () => {
  let db: PGlite;
  let client: SupabaseClient;

  /** The same client, recording the calls to one function and how many requests are open at once. */
  const watched = (fail?: { code: string; message: string }) => {
    const seen = { calls: [] as string[], open: 0, most: 0 };
    const rpc = async (name: string, args: Record<string, unknown>) => {
      seen.calls.push(name);
      seen.open += 1;
      seen.most = Math.max(seen.most, seen.open);
      try {
        await new Promise((resolve) => setTimeout(resolve, 2));
        return fail ? { data: null, error: fail } : await client.rpc(name, args);
      } finally { seen.open -= 1; }
    };
    return { seen, client: { from: client.from.bind(client), rpc } as unknown as SupabaseClient };
  };

  const TERMS = ["legal executive", "LEGAL", "Executive", "100%", "a_b", "o'brien", "c++ \\ c", "profile only", "nobody has this"];
  const listed = async (text: string) =>
    (await filterRecords(client, ORG, parseFilters({ keywords: [{ text, required: true }] }), 1, 20, undefined, true)).total;

  before(async () => {
    db = await freshDb();
    await db.exec("do $$ begin create role service_role; exception when duplicate_object then null; end $$");
    await db.exec(readFileSync("supabase/migrations/20261130000003_recruitment_search_performance.sql", "utf8"));
    await db.exec("alter table candidate_resume_files add column if not exists sourced_role text");
    // The affected deployment has resume_sourced_roles but lacks the earlier role-search columns.
    await db.exec(readFileSync("supabase/migrations/20261214000003_resume_designation_search.sql", "utf8"));
    await db.query("insert into organizations (id) values ($1), ($2)", [ORG, OTHER_ORG]);
    await db.query("insert into auth.users (id) values ($1)", [USER]);
    client = pgliteSupabase(db);
    const add = async (org: string, n: number, fields: Record<string, unknown>) =>
      (await createRecord(client, org, USER, { phone: `98765000${10 + n}`, email: `p${n}@example.test`, ...fields })).record.candidateId;
    await add(ORG, 1, { fullName: "Asha", currentDesignation: "Legal Executive" });
    const resume = await add(ORG, 2, { fullName: "Bilal", currentDesignation: "Officer" });
    const apart = await add(ORG, 3, { fullName: "Chitra", currentDesignation: "100% a_b O'Brien C++ \\ C" });
    const blocked = await add(ORG, 4, { fullName: "Dev", currentDesignation: "Legal Executive" });
    await add(OTHER_ORG, 5, { fullName: "Esha", currentDesignation: "Legal Executive" });
    await db.query("update candidates set resume_text = 'Worked as a legal executive in Pune' where id = $1", [resume]);
    await db.query(`update candidates set resume_text = 'Executive, not legal', profile_data = '{"Note": "PROFILE Only"}' where id = $1`, [apart]);
    await db.query("update candidates set blacklisted_at = now(), blacklist_reason = 'did_not_join' where id = $1", [blocked]);
    await db.exec(`alter table candidates add column if not exists removal_completed_at timestamptz,
      add column if not exists removed_at timestamptz, add column if not exists do_not_contact_at timestamptz`);
    const rows = async () => (await db.query("select to_jsonb(r) - 'sourced_roles' - 'search_sourced_roles' as row from candidate_filter_records r order by id")).rows;
    const original = await rows();
    const migration = readFileSync("supabase/migrations/20261218000001_candidate_filter_joins.sql", "utf8");
    await db.exec(migration);
    await db.exec(migration);
    assert.deepEqual(await rows(), original);
  });
  after(async () => { await db.close(); });

  it("keeps private profiles out of the optimized view", async () => {
    await db.exec("begin");
    try {
      await db.exec(`update candidates set do_not_contact_at = now() where full_name = 'Asha';
        update candidates set removed_at = now() where full_name = 'Bilal';
        update candidates set removal_completed_at = now() where full_name = 'Chitra'`);
      assert.deepEqual((await db.query("select full_name from candidate_filter_records order by full_name")).rows,
        [{ full_name: "Dev" }, { full_name: "Esha" }]);
    } finally { await db.exec("rollback"); }
  });

  it("before the migration, counts a few at a time instead of all at once", async () => {
    const { seen, client: slow } = watched();
    const counts = await keywordCounts(slow, ORG, TERMS);
    assert.deepEqual(counts.map((c) => c.text), TERMS);
    for (const c of counts) assert.equal(c.count, await listed(c.text), c.text);
    assert.ok(seen.most <= 2, `${seen.most} at once`);
  });

  it("counts every keyword in one call, each exactly as the search lists it", async () => {
    await db.exec(COUNTS_MIGRATION);
    await db.exec(COUNTS_MIGRATION);
    const { seen, client: fast } = watched();
    const counts = await keywordCounts(fast, ORG, TERMS);
    assert.deepEqual(seen.calls, ["recruitment_keyword_counts"]);
    assert.deepEqual(counts.map((c) => c.text), TERMS);
    for (const c of counts) assert.equal(c.count, await listed(c.text), c.text);
    const by = new Map(counts.map((c) => [c.text, c.count]));
    assert.deepEqual([by.get("legal executive"), by.get("100%"), by.get("profile only"), by.get("nobody has this")], [2, 1, 1, 0]);
    assert.deepEqual(await keywordCounts(fast, ORG, []), []);
  });

  it("gives no numbers when the database times out, and does not ask again", async () => {
    const { seen, client: busy } = watched({ code: "57014", message: "canceling statement due to statement timeout" });
    assert.deepEqual(await keywordCounts(busy, ORG, ["legal", "sales"]), [{ text: "legal", count: null }, { text: "sales", count: null }]);
    assert.equal(seen.calls.length, 1);
  });
});
