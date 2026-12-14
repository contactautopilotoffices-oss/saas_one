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
import { documentInvite } from '../../backend/lib/candidates/onboarding-documents';

test('HR and candidate complete onboarding through the portal and dashboard HTTP handlers', {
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
    await page.goto('https://portal.test/' + org + '/hr-onboarding?case=' + intake);
    await page.getByLabel('Current address', { exact: true }).fill('Synthetic address');
    await page.getByRole('button', { name: 'Validate handoff' }).click();
    await page.getByText('Collecting documents', { exact: true }).waitFor();
    const [{ case_id: id }] =
      (await db.query<{ case_id: string }>('select case_id from mh2_intakes where id=$1', [intake])).rows;
    assert.ok(
      mail.some((m) => m.to === email && m.subject === 'Welcome · Your onboarding documents'),
      'the candidate checklist email is sent when the handoff is validated, not left for the cron',
    );
    assert.equal(
      (await db.query<{ n: number }>(
        'select count(*)::int n from mh2_deliveries where case_id=$1 and sent_at is null',
        [id],
      )).rows[0].n,
      0,
      'nothing from the handoff is left queued',
    );
    const pdf = {
      name: 'test.pdf',
      mimeType: 'application/pdf',
      buffer: Buffer.from('%PDF-1.4\nSynthetic fixture\n%%EOF'),
    };
    if (existsSync('C:/Program Files/Google/Chrome/Application/chrome.exe')) {
      process.env.PUPPETEER_EXECUTABLE_PATH = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
    }
    await page.getByRole('button', { name: 'Generate approved appointment PDF' }).click();
    await page.getByRole('button', { name: 'Replace issued PDF' }).waitFor({ timeout: 60000 });
    const candidate = await context.newPage();
    await candidate.setViewportSize({ width: 390, height: 850 });
    await candidate.goto(documentInvite(org, id, email));
    await candidate.getByRole('button', { name: 'Documents', exact: true }).click();
    await candidate.getByRole('button', { name: 'Confirm joining date' }).click();
    await candidate.getByText('Joining date confirmed.').waitFor();
    const items =
      (await db.query<{ checklist: { id: string; code: string; label: string; required: boolean }[] }>(
        'select checklist from recruitment_onboarding_cases where id=$1',
        [id],
      )).rows[0].checklist;
    for (const item of items.filter((i) => i.required)) {
      if (item.code === 'pan') await candidate.getByLabel('PAN number').fill('ABCDE1234F');
      if (item.code === 'bank') await candidate.getByLabel('Bank account number').fill('000123456789');
      const section = candidate.locator('section.rf-card').filter({
        has: candidate.getByRole('heading', { name: item.label, exact: true }),
      }).last();
      await section.getByLabel('Choose a file for ' + item.label).setInputFiles(pdf);
      await section.getByRole('button', { name: 'Upload document', exact: true }).click();
      await candidate.getByRole('status').getByText(item.label + ' was received by HR.', { exact: true })
        .waitFor();
    }
    await page.reload();
    const required = items.filter((i) => i.required);
    for (const [index, item] of required.entries()) {
      const line = page.getByRole('listitem').filter({ has: page.getByText(item.label, { exact: true }) });
      await line.getByRole('button', { name: 'Verify', exact: true }).click();
      if (index < required.length - 1) await line.getByText('Required · verified', { exact: true }).waitFor();
      else await page.getByText('Background check', { exact: true }).waitFor();
    }
    await page.getByLabel('Private verification report').setInputFiles(pdf);
    await page.getByRole('button', { name: 'Record background check' }).click();
    await page.getByLabel('Actual joining date').fill('2024-05-02');
    await page.getByRole('button', { name: 'Confirm actual joining' }).click();
    await page.getByText('E001', { exact: true }).waitFor();
    assert.equal(
      (await db.query<{ v: string }>(
        'select effective_date::text v from hr_payroll_joiners where onboarding_case_id=$1',
        [id],
      )).rows[0].v,
      '2024-05-02',
    );
    await candidate.reload();
    await candidate.getByRole('status').getByText(/unavailable/i).waitFor();
    actor = manager;
    await page.reload();
    await page.getByText('E001', { exact: true }).waitFor();
    assert.equal(await page.getByText('Offered CTC', { exact: true }).count(), 0);
    const task = page.getByRole('listitem').filter({
      has: page.getByText('Day 7 manager check-in', { exact: true }),
    });
    await task.getByLabel('Comments').fill('Discussed the first week.');
    await task.getByRole('button', { name: 'Save task' }).click();
    await task.getByText('Discussed the first week.').waitFor();
    actor = head;
    await page.reload();
    await page.getByRole('link', { name: 'Download private verification report' }).waitFor();
    await db.query('update employee_profiles set user_id=$1 where employee_code=$2 and organization_id=$3', [
      employee,
      'E001',
      org,
    ]);
    await db.query(
      "insert into employee_profiles(organization_id,user_id,employee_code,first_name,last_name,email,department,location) values($1,$2,'B017','Test','Buddy','buddy@example.test','Operations','Test Site')",
      [org, manager],
    );
    await db.query(
      "update hr_payroll_joiners set confirmed_at='2024-05-12T12:00:00+05:30' where onboarding_case_id=$1",
      [id],
    );
    await db.query('select mh2_configure($1,$2,$3)', [
      org,
      ops,
      JSON.stringify({ kind: 'cutoff', date: '2024-05-25' }),
    ]);
    await db.query('select mh2_tick()');
    async function switchTo(user: string) {
      actor = user;
      await page.reload();
      await page.getByText('E001', { exact: true }).waitFor();
    }
    async function finish(label: string, note?: string) {
      const item = page.getByRole('listitem').filter({ has: page.getByText(label, { exact: true }) });
      if (note) await item.getByLabel('Comments').fill(note);
      await item.getByRole('button', { name: 'Save task' }).click();
      await item.getByText(/· Completed/).waitFor();
    }
    await switchTo(hr);
    assert.equal(
      await page.getByLabel('Action', { exact: true }).count(),
      1,
      (await page.locator('body').innerText()).slice(0, 1200),
    );
    await page.getByLabel('Action', { exact: true }).selectOption('buddy');
    await page.getByLabel('Buddy', { exact: true }).selectOption(manager);
    await page.getByRole('button', { name: 'Assign a buddy', exact: true }).click();
    await page.getByText('staff', { exact: true }).first().waitFor();
    await finish('HR induction');
    await switchTo(hod);
    await finish('Department induction');
    await switchTo(it);
    await finish('Provision employee access');
    await switchTo(admin);
    await finish('Issue employee assets');
    await switchTo(employee);
    await finish('Workplace policy · 1');
    await finish('Systems training · 1');
    await finish('Day 30 employee feedback', 'Received my training.');
    await switchTo(manager);
    await finish('Day 30 manager check-in', 'Discussed progress.');
    await finish('Day 60 manager check-in', 'Ready for review.');
    async function decide(action: string, label: string) {
      await page.getByLabel('Action', { exact: true }).selectOption(action);
      await page.getByLabel('Reason or supporting comments').fill('Completed review for ' + action);
      await page.getByRole('button', { name: label, exact: true }).click();
      await page.getByText('Completed review for ' + action, { exact: false }).first().waitFor();
    }
    await decide('recommend', 'Submit probation recommendation');
    await switchTo(hod);
    await decide('hod_review', 'Review recommendation');
    await switchTo(head);
    await decide('head_review', 'Decide probation outcome');
    const decision = (await db.query<{ id: string }>(
      "select id::text from mh2_history where case_id=$1 and event='head_review'",
      [id],
    )).rows[0].id;
    const auditUrl = '/api/hr/onboarding?org=' + org + '&id=' + id + '&history=' + decision;
    for (const method of ['PATCH', 'DELETE']) {
      assert.equal(
        await page.evaluate(async ([url, m]) => (await fetch(url, { method: m })).status, [auditUrl, method]),
        403,
      );
    }
    assert.deepEqual(
      (await db.query(
        `select (select count(*)::int from mh2_history where id=$1 and event='head_review') retained,
       count(*)::int denied from mh2_history where case_id=$2 and actor_id=$3 and event='audit_edit_denied' and details->>'entry'=$1::text`,
        [decision, id, head],
      )).rows[0],
      { retained: 1, denied: 2 },
    );
    await switchTo(ops);
    await page.getByLabel('Action', { exact: true }).selectOption('release_letter');
    await page.getByRole('button', { name: 'Release approved letter', exact: true }).click();
    await page.getByText(/Round 1 · Released/).waitFor();
    const closed = page.waitForResponse((r) =>
      r.url().includes('/api/hr/onboarding') && r.request().method() === 'POST'
    );
    await page.getByRole('button', { name: 'Close onboarding', exact: true }).click();
    const closure = await closed;
    assert.equal(closure.status(), 200, await closure.text());
    await page.getByText('Closed', { exact: true }).waitFor();
    await switchTo(employee);
    await page.getByText(/Round 1 · Released/).click();
    await page.getByText(/We confirm Test Employee, employee E001/).waitFor();
    const released = await page.getByRole('link', { name: 'Download released letter' }).evaluate(
      async (a) => {
        const response = await fetch((a as HTMLAnchorElement).href);
        const signature = new Uint8Array(await response.arrayBuffer()).slice(0, 5);
        return {
          status: response.status,
          type: response.headers.get('content-type'),
          signature: String.fromCharCode(...signature),
        };
      },
    );
    assert.deepEqual(released, { status: 200, type: 'application/pdf', signature: '%PDF-' });

    // Location HR owner: City → Property as on the requisition form, and only HR Executives and HR Heads to
    // choose from. The new HR Executive has no property membership, as after a role change in the user directory.
    await db.query("update properties set city='Mumbai' where id=$1", [site]);
    const covering = await member('hr');
    await switchTo(head);
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.getByLabel('Configuration').selectOption('owner');
    const ownerPicker = page.getByLabel('HR owner (HR Executive or HR Head)', { exact: true });
    const owners = await ownerPicker.locator('option').allTextContents();
    assert.deepEqual(owners.slice(1).sort(), ['hr', 'hr', 'hr_head'], 'only HR Executives and the HR Head are offered');
    assert.equal(await page.getByLabel('Property', { exact: true }).isDisabled(), true);
    await page.getByLabel('Location', { exact: true }).selectOption('Mumbai');
    await page.getByLabel('Property', { exact: true }).selectOption(site);
    await ownerPicker.selectOption(covering);
    if (process.env.MH2_SCREENSHOT) await page.screenshot({ path: process.env.MH2_SCREENSHOT, fullPage: true });
    const saved = page.waitForResponse((r) => r.url().includes('/api/hr/onboarding') && r.request().method() === 'POST');
    await page.getByRole('button', { name: 'Save configuration' }).click();
    const owner = await saved;
    assert.equal(owner.status(), 200, await owner.text());
    assert.equal(
      (await db.query<{ owner_id: string }>('select owner_id from mh2_locations where property_id=$1', [site])).rows[0]
        .owner_id,
      covering,
    );
    assert.deepEqual(errors, []);
    await context.close();
  } finally {
    await browser.close();
    await db.close();
  }
});
