import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { PGlite } from '@electric-sql/pglite';
import { build } from 'esbuild';
import { pgliteSupabase } from '../candidates/pglite-supabase';
import type { JsonCaller } from '../../backend/lib/candidates/models';

export async function formsFixture(importModel?: JsonCaller) {
  const db = new PGlite();
  const org = randomUUID(), otherOrg = randomUUID(), hr = randomUUID(), tenant = randomUUID();
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create table auth.users(id uuid primary key);
    create table organizations(id uuid primary key);
    create table users(id uuid primary key, is_master_admin boolean default false);
    create table organization_memberships(organization_id uuid,user_id uuid,role text,is_active boolean default true);
    create table task_manager_ai_models(job text constraint task_manager_ai_models_job_check check(job in ('hr_answer')));
  `);
  await db.exec(await readFile('supabase/migrations/20261207000003_hr_forms.sql', 'utf8'));
  await db.exec(await readFile('supabase/migrations/20261207000006_hr_form_messages.sql', 'utf8'));
  await db.exec(await readFile('supabase/migrations/20261209000002_hr_forms_settings_reports_sheets.sql', 'utf8'));
  await db.query('insert into organizations values ($1),($2)', [org, otherOrg]);
  await db.query('insert into auth.users values ($1),($2)', [hr, tenant]);
  await db.query('insert into users(id) select id from auth.users');
  await db.query("insert into organization_memberships values ($1,$2,'hr',true),($1,$3,'tenant',true),($4,$2,'hr_ops',true)", [org, hr, tenant, otherOrg]);
  const admin = pgliteSupabase(db);
  let user: string | null = hr;
  let modelFailure = false;
  let reportReply: ((req: Parameters<JsonCaller>[0]) => string) | null = null;
  const model: JsonCaller = async req => {
    if (modelFailure) throw Error('Test provider offline');
    if (req.label === 'HR form question import' && importModel) return importModel(req);
    if (req.label.startsWith('HR form report')) {
      if (reportReply) return { model: 'test', text: reportReply(req) };
      const input = JSON.parse(req.user);
      if (req.label === 'HR form report') return { model: 'test', text: JSON.stringify({ title: 'Report: ' + (input.request || 'general'),
        sections: [{ title: 'Summary', body: input.data.responses + ' responses.' }, { title: 'Themes', body: 'Scheduling.' }] }) };
      const id = input.target_section_id ?? input.report[0].id;
      return { model: 'test', text: JSON.stringify({ reply: 'Updated one part.', edits: [{ op: 'replace', id, after: '', title: 'Summary', body: 'Shorter: ' + input.request }] }) };
    }
    const { comments, responses } = JSON.parse(req.user);
    return { model: 'test', text: JSON.stringify({ summary: 'Overview of ' + responses + ' responses.',
      themes: comments.length ? [{ title: 'Scheduling', sources: [1] }] : [] }) };
  };
  const bundle = await build({
    stdin: { contents: 'export * as manage from "./app/api/hr/forms/route"; export * as respond from "./app/api/public/hr-forms/[token]/route";', resolveDir: process.cwd() },
    bundle: true, write: false, platform: 'node', format: 'cjs', external: ['next/*','zod'],
    plugins: [{ name: 'local-services', setup(b) {
      b.onResolve({filter: /\/(?:supabase\/(?:server|admin)|candidates\/(?:models|parse-sheet|records)|utils\/rate-limiter)$/}, () => ({ path: 'forms-fixture', external: true }));
    } }],
  });
  const services = {
    createAdminClient: () => admin, createClient: () => ({ auth: { getUser: () => ({ data: { user: user && { id: user } } }) } }),
    jobCaller: () => model, checkRateLimit: () => ({ allowed: true }), getClientIP: () => '127.0.0.1',
  };
  const mod = { exports: {} };
  const realRequire = createRequire(import.meta.url);
  new Function('module','exports','require',bundle.outputFiles[0].text)(mod,mod.exports,(k: string) => k === 'forms-fixture' ? services : realRequire(k));
  const { manage, respond } = mod.exports as { manage: typeof import('../../app/api/hr/forms/route'); respond: typeof import('../../app/api/public/hr-forms/[token]/route') };
  async function dispatch(req: Request) {
    const url = new URL(req.url);
    if (url.pathname === '/api/hr/forms') return req.method === 'GET' ? manage.GET(req) : manage.POST(req);
    const context = { params: Promise.resolve({ token: url.pathname.split('/').pop()! }) };
    return req.method === 'GET' ? respond.GET(req, context) : respond.POST(req, context);
  }
  function request(path: string, body?: unknown) {
    return dispatch(new Request('http://localhost' + path, body === undefined ? {} : {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    }));
  }
  return { db, org, otherOrg, hr, tenant, dispatch, request, setUser: (v: string | null) => { user = v; },
    failModel: (v: boolean) => { modelFailure = v; }, replyToReports: (v: typeof reportReply) => { reportReply = v; } };
}
