import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { database } from './mh2-fixture';
import { pgliteSupabase } from './pglite-supabase';

test('HR runs the onboarding pipeline board: offered, task set-up, finalize and document reminder', {
  timeout: 180000,
}, async () => {
  const db = await database(),
    browser = await chromium.launch({
      executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ||
        ['C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium'].find(existsSync),
    });
  try {
    const org = randomUUID(),
      site = randomUUID(),
      intake = randomUUID(),
      email = 'synthetic@example.test',
      client = pgliteSupabase(db);
    await db.query('insert into organizations(id) values($1)', [org]);
    await db.query("insert into properties(id,organization_id,name,code) values($1,$2,'Test Site','SITE')", [
      site,
      org,
    ]);
    async function member(role: string) {
      const id = randomUUID();
      await db.query('insert into auth.users(id) values($1)', [id]);
      await db.query('insert into users(id,full_name,email) values($1,$2,$3)', [
        id,
        role,
        id + '@example.test',
      ]);
      await db.query('insert into organization_memberships(organization_id,user_id,role) values($1,$2,$3)', [
        org,
        id,
        role,
      ]);
      return id;
    }
    const ops = await member('hr_ops'),
      hr = await member('hr'),
      head = await member('hr_head'),
      manager = await member('staff'),
      hod = await member('hod'),
      employee = await member('employee'),
      it = await member('it'),
      admin = await member('admin');
    const materials = ['policy', 'training'].map((kind) => ({
      kind,
      label: kind === 'policy' ? 'Workplace policy' : 'Systems training',
      version: '1',
      url: 'https://kb.example.test/' + kind,
      mandatory: true,
    }));
    await db.query('select mh2_configure($1,$2,$3)', [
      org,
      head,
      JSON.stringify({
        kind: 'settings',
        revision: 0,
        config: {
          packs: materials,
          letterTemplates: {
            appointment: 'Appointment of {{name}} as {{role}} from {{joiningDate}}.',
            confirm: 'We confirm {{name}}, employee {{employee_code}}, as {{role}}.',
          },
        },
      }),
    ]);
    for (const user of [ops, hr]) {
      await db.query(
        'insert into property_memberships(organization_id,user_id,property_id,is_active) values($1,$2,$3,true)',
        [org, user, site],
      );
    }
    await db.query('insert into organization_settings(organization_id,recruitment_config) values($1,$2)', [
      org,
      JSON.stringify({ departmentHeads: [{ department: 'Operations', userId: hod }] }),
    ]);
    const profile = {
      name: 'Test Employee',
      email,
      phone: '9000001234',
      dob: '1998-02-02',
      gender: 'female',
      role: 'Trainee',
      department: 'Operations',
      site,
      location: 'Test Site',
      manager,
      employmentType: 'onroll',
      grade: 'T',
      ctc: '100000',
      salaryTemplate: 'Annual test structure',
      offerDate: '2024-03-01',
      offerRef: 'TEST-01',
      approvalRef: 'Approval-01',
      joiningDate: '2024-05-01',
      noticeServed: '0',
      requisition: 'REQ-01',
      requisitionType: 'new',
      source: 'Direct',
    };
    await db.query('select mh2_update_intake($1,$2,$3,0,$4,null)', [
      org,
      ops,
      intake,
      JSON.stringify(profile),
    ]);
    process.env.MH2_DOCUMENT_KEY = Buffer.alloc(32, 21).toString('base64');
    process.env.NEXT_PUBLIC_APP_URL = 'https://portal.test';
    const root = process.cwd();
    const clientJs = (await build({
      stdin: {
        resolveDir: root,
        loader: 'tsx',
        contents:
          `import React from 'react';import {createRoot} from 'react-dom/client';import Workspace from './frontend/components/candidates/OnboardingWorkspace';createRoot(document.getElementById('root')).render(<Workspace org="${org}" initialId={new URLSearchParams(location.search).get('case')||undefined}/>);`,
      },
      bundle: true,
      write: false,
      platform: 'browser',
      jsx: 'automatic',
      tsconfig: 'tsconfig.json',
      define: { 'process.env.NODE_ENV': '"production"' },
    })).outputFiles[0].text;
    // Substitute only the external database connection and login identity. Execute the actual API handlers and SQL grants.
    let actor: string = ops;
    const mail: { to: string; subject: string }[] = [];
    const compiled = (await build({
      stdin: {
        resolveDir: root,
        contents:
          "export * as workflow from './app/api/hr/onboarding/route'; export * as portal from './app/api/public/hr-onboarding/route'",
      },
      bundle: true,
      platform: 'node',
      packages: 'external',
      format: 'cjs',
      tsconfig: 'tsconfig.json',
      write: false,
      plugins: [{
        name: 'isolated-session',
        setup(b) {
          b.onResolve(
            { filter: /^@\/backend\/lib\/(auth\/callerAccess|candidates\/access)$/ },
            (a) => ({ path: a.path, namespace: 'fixture' }),
          );
          b.onResolve({ filter: /^\.\/company-email$/ }, (a) => ({ path: a.path, namespace: 'fixture' }));
          b.onLoad(
            { filter: /.*/, namespace: 'fixture' },
            (a) => ({
              contents: a.path.endsWith('company-email')
                ? 'export const companyEmail=async(db,org,to,subject)=>{fixture.mail.push({to,subject});};export const setCompanyMailbox=async()=>({ok:true});'
                : a.path.endsWith('callerAccess')
                ? 'export const resolveCaller=async()=>({userId:fixture.actor(),email:"tester@example.test"});export const isCallerError=()=>false;export const isInternalOrgMember=async(c,org)=>org===fixture.org;'
                : 'export const getCandidatesAdmin=()=>fixture.client;export const candidateRoleFacts=()=>null;export const resolveCandidateAccess=()=>false;',
            }),
          );
        },
      }],
    })).outputFiles[0].text;
    const out = {
      exports: {} as Record<string, Record<string, (r: Request) => Promise<Response> | Response>>,
    };
    new Function('module', 'exports', 'require', 'fixture', compiled)(
      out,
      out.exports,
      createRequire(resolve(root, 'package.json')),
      { actor: () => actor, org, client, mail },
    );
    const context = await browser.newContext(), errors: string[] = [];
    await context.route('https://portal.test/**', async (route) => {
      try {
        const r = route.request(), url = new URL(r.url()), path = url.pathname;
        if (path === '/bundle.js') {
          return route.fulfill({ contentType: 'application/javascript', body: clientJs });
        }
        if (path.startsWith('/apply/assets/')) {
          return route.fulfill({
            contentType: path.endsWith('.js') ? 'application/javascript' : 'text/css',
            body: readFileSync('public' + path),
          });
        }
        if (!path.startsWith('/api/')) {
          return route.fulfill({
            contentType: 'text/html',
            body:
              '<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div><script src="/bundle.js"></script></body></html>',
          });
        }
        const method = r.method(),
          body = r.postDataBuffer(),
          request = new Request(r.url(), {
            method,
            headers: r.headers(),
            ...(body ? { body: new Uint8Array(body) } : {}),
          });
        const handler = path === '/api/public/hr-onboarding' ? out.exports.portal : out.exports.workflow;
        const response = await handler[method](request);
        await route.fulfill({
          status: response.status,
          headers: Object.fromEntries(response.headers),
          body: Buffer.from(await response.arrayBuffer()),
        });
      } catch (e) {
        errors.push(String(e));
        await route.fulfill({ status: 500, json: { error: String(e) } });
      }
    });
    const page = await context.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('dialog', (d) => d.accept());
    // Offered: the handoff waits here until HR starts onboarding, which opens today's case screen.
    await page.goto('https://portal.test/' + org + '/hr-onboarding');
    await page.getByRole('button', { name: /Offered/ }).click();
    await page.getByRole('row', { name: /Test Employee/ }).getByRole('button', { name: 'Start onboarding' }).click();
    await page.getByLabel('Current address', { exact: true }).fill('Synthetic address');
    await page.getByRole('button', { name: 'Validate handoff' }).click();
    await page.getByText('Collecting documents', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'All cases' }).click();
    // Onboarding task: tick an extra document and an asset, then finalize.
    await page.getByRole('button', { name: /Onboarding task/ }).click();
    await page.getByRole('row', { name: /Test Employee/ }).getByRole('button', { name: 'Set up' }).click();
    const setup = page.getByRole('dialog');
    await setup.getByText('Mandatory').first().waitFor();
    assert.ok(await setup.getByRole('checkbox', { disabled: true, checked: true }).count() > 0);
    await setup.getByLabel('Another document').fill('Police verification');
    await setup.getByRole('button', { name: 'Add', exact: true }).first().click();
    await setup.getByLabel('Another asset').fill('Laptop');
    await setup.getByRole('button', { name: 'Add', exact: true }).last().click();
    if (process.env.BOARD_SHOT) await page.screenshot({ path: process.env.BOARD_SHOT + '-task.png' });
    await setup.getByRole('button', { name: 'Save and finalize' }).click();
    await page.getByText('Test Employee finalized.', { exact: false }).waitFor();
    const [state] = (await db.query<{ finalized: boolean; assets: string[]; labels: string[] }>(
      `select s.finalized_at is not null as finalized, s.assets,
        array(select e->>'label' from jsonb_array_elements(c.checklist) e) as labels
       from mh2_case_setup s join recruitment_onboarding_cases c on c.id=s.case_id
       join mh2_intakes i on i.case_id=c.id where i.id=$1`,
      [intake],
    )).rows;
    assert.equal(state.finalized, true);
    assert.deepEqual(state.assets, ['Laptop']);
    assert.ok(state.labels.includes('Police verification'));
    // Onboarding status: counters, the document popover and a single-document reminder.
    await page.getByRole('button', { name: /Onboarding status/ }).click();
    const row = page.getByRole('row', { name: /Test Employee/ });
    await row.getByText('Pending documents').waitFor();
    await row.getByRole('button', { name: /^0\/\d+\/\d+/ }).click();
    const docs = page.getByRole('dialog');
    const sent = mail.length;
    await docs.getByRole('row', { name: /Police verification/ }).getByRole('button', { name: 'Send reminder' }).click();
    await docs.getByRole('status').getByText(/Reminder sent to Test Employee for Police verification/).waitFor();
    assert.ok(mail.length > sent);
    if (process.env.BOARD_SHOT) await page.screenshot({ path: process.env.BOARD_SHOT + '-status.png' });
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
