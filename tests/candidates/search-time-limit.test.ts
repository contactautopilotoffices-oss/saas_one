// Owner 2026-12-16: candidate searches stop after 5 s (migrations 20261216000006 and 20261216000007) so a slow
// search frees its database connection instead of holding it for the 8 s API limit while logins wait.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, it } from "node:test";
import { PGlite } from "@electric-sql/pglite";

let db: PGlite;
before(async () => {
  db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role; create role authenticator;
    create function public.recruitment_candidate_page(p_org uuid, p_filters jsonb, p_sort text, p_ascending boolean, p_offset int, p_limit int)
      returns jsonb language sql set search_path = public as $$ select '{}'::jsonb $$;
    create function public.recruitment_keyword_counts(p_org uuid, p_filters jsonb, p_keywords text[])
      returns int[] language sql as $$ select array[]::int[] $$;
    create function public.recruitment_candidate_matches(p_org uuid, p_filters jsonb, p_sort text, p_ascending boolean)
      returns table(id uuid) language sql as $$ select null::uuid where false $$;`);
  await db.exec(readFileSync("supabase/migrations/20261216000006_candidate_search_time_limit.sql", "utf8"));
  await db.exec(readFileSync("supabase/migrations/20261216000007_candidate_list_time_limit.sql", "utf8"));
});
after(async () => { await db.close(); });

const config = async (name: string) =>
  (await db.query<{ cfg: string[] | null }>("select proconfig cfg from pg_proc where proname = $1", [name])).rows[0].cfg ?? [];

it("limits the two search calls to 5 s and leaves the outreach matcher alone", async () => {
  assert.ok((await config("recruitment_candidate_page")).includes("statement_timeout=5s"));
  assert.ok((await config("recruitment_candidate_page")).includes("search_path=public"));
  assert.ok((await config("recruitment_keyword_counts")).includes("statement_timeout=5s"));
  assert.ok(!(await config("recruitment_candidate_matches")).some((c) => c.startsWith("statement_timeout")));
});

it("lowers the limit only for list reads of the candidate views", async () => {
  const timeoutAfter = async (method: string, path: string) => {
    await db.exec("begin; set local statement_timeout = '8s'");
    try {
      await db.query("select set_config('request.method', $1, true), set_config('request.path', $2, true)", [method, path]);
      await db.query("select public.pgrst_request_limits()");
      return (await db.query<{ t: string }>("select current_setting('statement_timeout') t")).rows[0].t;
    } finally {
      await db.exec("rollback");
    }
  };
  assert.equal(await timeoutAfter("GET", "/candidate_filter_records"), "5s");
  assert.equal(await timeoutAfter("HEAD", "/candidate_records"), "5s");
  assert.equal(await timeoutAfter("PATCH", "/candidate_records"), "8s");
  assert.equal(await timeoutAfter("GET", "/tickets"), "8s");
  assert.equal(await timeoutAfter("POST", "/rpc/candidate_resolve_profiles"), "8s");
  // A request with no path (e.g. a direct database session) is left alone.
  await db.exec("begin; set local statement_timeout = '8s'");
  try {
    await db.query("select public.pgrst_request_limits()");
    assert.equal((await db.query<{ t: string }>("select current_setting('statement_timeout') t")).rows[0].t, "8s");
  } finally {
    await db.exec("rollback");
  }
});

it("registers the hook with the API's login role", async () => {
  const { rows } = await db.query<{ cfg: string[] }>("select rolconfig cfg from pg_roles where rolname = 'authenticator'");
  assert.ok(rows[0].cfg.includes("pgrst.db_pre_request=public.pgrst_request_limits"));
});
