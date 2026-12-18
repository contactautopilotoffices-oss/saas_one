import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { exitFixture } from './mh6-fixture';
import { pgliteSupabase } from '../candidates/pglite-supabase';

test('employee self-service through HR closure and limited document access in the browser', {
  timeout: 180000,
}, async () => {
  const f = await exitFixture(), root = process.cwd();
  const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ||
    ['C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium'].find(existsSync);
  const browser = await chromium.launch({ executablePath });
  if (executablePath) process.env.PUPPETEER_EXECUTABLE_PATH = executablePath;
  try {
    let actor: string = f.employee;
    const bundled = (await build({
      stdin: {
        resolveDir: root,
        loader: 'tsx',
        contents:
          `import React from 'react';import {createRoot} from 'react-dom/client';import Workspace from './frontend/components/hr/ExitWorkspace';import Limited from './app/my-exit/page';createRoot(document.getElementById('root')).render(location.pathname==='/my-exit'?<Limited/>:<Workspace org="${f.org}" initialCase={new URLSearchParams(location.search).get('case')||undefined}/>);`,
      },
      bundle: true,
      write: false,
      outdir: 'mh6-browser-bundle',
      loader: { '.css': 'local-css' },
      jsx: 'automatic',
      platform: 'browser',
      tsconfig: 'tsconfig.json',
      define: { 'process.env.NODE_ENV': '"production"', 'process.env': '{}' },
    })).outputFiles;
    const client = bundled.find((o) => o.path.endsWith('.js'))!.text;
    const styles = bundled.find((o) => o.path.endsWith('.css'))?.text || '';
    const backend = (await build({
      stdin: {
        resolveDir: root,
        contents:
          "export * from './app/api/hr/exits/route';export {GET as cronGet} from './app/api/cron/hr-exit-management/route'",
      },
      bundle: true,
      write: false,
      format: 'cjs',
      jsx: 'automatic',
      platform: 'node',
      packages: 'external',
      tsconfig: 'tsconfig.json',
      define: {
        'process.env.CRON_SECRET': '"synthetic-worker"',
        'process.env.NEXT_PUBLIC_APP_URL': '"https://exit.test"',
      },
      plugins: [{
        name: 'synthetic-login',
        setup(b) {
          b.onResolve(
            { filter: /^@\/backend\/lib\/(auth\/callerAccess|supabase\/admin|candidates\/company-email)$/ },
            (a) => ({ path: a.path, namespace: 'sessions' }),
          );
          b.onLoad(
            { filter: /.*/, namespace: 'sessions' },
            (a) => ({
              contents: a.path.endsWith('callerAccess')
                ? 'export const resolveCaller=async()=>({userId:fixture.actor()});export const isCallerError=()=>false;'
                : a.path.endsWith('company-email')
                ? 'export const companyEmail=fixture.send;'
                : 'export const supabaseAdmin=fixture.db;',
            }),
          );
        },
      }],
    })).outputFiles[0].text;
    const receipts: { to: string; attachments: { filename: string; content: Buffer }[] }[] = [];
    const send = async (
      _db: unknown,
      _org: string,
      to: string,
      _subject: string,
      _html: string,
      attachments: { filename: string; content: Buffer }[] = [],
    ) => {
      receipts.push({ to, attachments });
    };
    const out = { exports: {} as Record<string, (r: Request) => Promise<Response>> };
    new Function('module', 'exports', 'require', 'fixture', backend)(
      out,
      out.exports,
      createRequire(resolve(root, 'package.json')),
      { actor: () => actor, db: pgliteSupabase(f.db), send },
    );
    const context = await browser.newContext({ viewport: { width: 390, height: 850 } }),
      errors: string[] = [];
    await context.route('https://exit.test/**', async (route) => {
      try {
        const r = route.request(), url = new URL(r.url());
        if (url.pathname === '/bundle.js') {
          return await route.fulfill({ contentType: 'application/javascript', body: client });
        }
        if (!url.pathname.startsWith('/api/')) {
          return await route.fulfill({
            contentType: 'text/html',
            body:
              '<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>' + styles + '</style></head><body><div id="root"></div><script src="/bundle.js"></script></body></html>',
          });
        }
        const bytes = r.postDataBuffer(),
          req = new Request(r.url(), {
            method: r.method(),
            headers: r.headers(),
            ...(bytes ? { body: new Uint8Array(bytes) } : {}),
          });
        const response = await out.exports[r.method()](req);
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
    page.setDefaultTimeout(12000);
    page.on('pageerror', (e) => errors.push(e.message));
    const home = 'https://exit.test/' + f.org + '/exit-management';
    await page.goto(home);
    await page.getByRole('button', { name: 'Submit my resignation' }).click().catch(async (error) => {
      throw new Error([String(error), ...errors, await page.locator('body').innerText()].join('\n'));
    });
    const today = await f.day(0), last = await f.day(-1);
    await page.getByLabel('Intended last working day').fill(await f.day(30));
    await page.getByLabel('Reason for resigning').fill('Change of career');
    await page.getByRole('button', { name: 'Submit resignation', exact: true }).click();
    await page.getByText('Change of career', { exact: true }).waitFor();
    const id = await f.scalar<string>('select id v from hr_exit_cases where employee_profile_id=$1', [
      f.profile,
    ]);
    await f.db.query('update hr_exit_cases set submitted_on=$2::date-30 where id=$1', [id, last]);
    await page.setViewportSize({ width: 1350, height: 900 });
    const switchTo = async (u: string) => {
      actor = u;
      await page.goto(home + '?case=' + id);
      await page.getByRole('heading', { name: 'Asha Test', exact: true }).waitFor();
    };
    const act = async (
      key: string,
      fields: Record<string, string> = {},
      selects: Record<string, string> = {},
      presses: string[] = [],
    ) => {
      await page.locator(`[data-action="${key}"]`).click();
      const dialog = page.getByRole('dialog');
      for (const name of presses) await dialog.getByRole('button', { name, exact: true }).click();
      for (const [label, value] of Object.entries(fields)) {
        await dialog.getByLabel(label, { exact: true }).fill(value);
      }
      for (const [label, value] of Object.entries(selects)) {
        await dialog.getByLabel(label, { exact: true }).selectOption(value);
      }
      const form = dialog.locator('form');
      const result = page.waitForResponse((r) =>
        r.request().method() === 'POST' && r.url().includes('/api/hr/exits')
      );
      const refreshed = page.waitForResponse((r) =>
        r.request().method() === 'GET' && r.url().includes('&case=' + id)
      );
      await form.locator('button[type=submit]').click();
      const response = await result;
      assert.equal(response.status(), 200, await response.text());
      await refreshed;
      await page.getByRole('heading', { name: 'Asha Test', exact: true }).waitFor();
    };
    await switchTo(f.ops);
    await act('ack');
    await act('confirm', { 'Last working day': last });
    await switchTo(f.manager);
    await act('handover', {
      Responsibility: 'Site opening',
      'Open items': 'Transfer keys',
      'Documents and references': 'Operations manual',
    }, { 'Receiving person': f.owner });
    await act('sign');
    await switchTo(f.hr);
    await act('interview', {
      'Themes · feed the attrition report': 'Career growth',
      Notes: 'Confidential interview',
    }, {}, ['Career']);
    await switchTo(f.hod);
    await act('schedule', { 'Date and time (your local time)': last + 'T09:00' });
    await switchTo(f.owner);
    let details = await f.read(f.ops, id);
    await act('clear', { 'Amount (₹)': '0', 'Reason or supporting evidence': 'No advance outstanding' }, {
      'Clearance line': details.lines.find((l: { label: string }) => l.label === 'Finance clearance')!.id,
    });
    await switchTo(f.it);
    await act('clear', { 'Amount (₹)': '0', 'Reason or supporting evidence': 'Inventory reconciled' }, {
      'Clearance line': details.lines.find((l: { label: string }) => l.label === 'IT clearance')!.id,
    });
    await act('it_confirm', { 'Reason or supporting evidence': 'Company access removed' });
    await switchTo(f.ops);
    await act('inputs', {
      'Attendance through': last,
      'Paid attendance days': '20',
      'Privilege leave balance (days)': '3',
      'Monthly basic salary (₹)': '30000',
      'Monthly gross salary (₹)': '50000',
      'Attendance and leave source reference': 'Payroll ledger approved',
    });
    await act('generate');
    details = await f.read(f.ops, id);
    await act('release', {}, { 'Reviewed input': details.statements[0].id });
    await switchTo(f.finance);
    await page.getByText(/Version 1 · original · Released/).click();
    const clearance = await page.getByRole('link', { name: 'Download signed clearance record' }).evaluate(
      async (a) => {
        const response = await fetch((a as HTMLAnchorElement).href);
        return new TextDecoder().decode((await response.arrayBuffer()).slice(0, 5));
      },
    );
    assert.equal(clearance, '%PDF-');
    const csv = await page.getByRole('link', { name: 'Download payroll input with clearance evidence' })
      .evaluate(async (a) => (await fetch((a as HTMLAnchorElement).href)).text());
    assert.match(csv, /Finance clearance/);
    const pdfBytes = await page.getByRole('link', { name: 'Download signed clearance record' }).evaluate(
      async (a) =>
        Array.from(new Uint8Array(await (await fetch((a as HTMLAnchorElement).href)).arrayBuffer())),
    );
    await page.getByRole('button', { name: 'Add payslip' }).click();
    await page.getByLabel('Payroll month').fill(today.slice(0, 7));
    await page.getByLabel('PDF payslip').setInputFiles({
      name: 'synthetic.pdf',
      mimeType: 'application/pdf',
      buffer: Buffer.from(pdfBytes),
    });
    const upload = page.waitForResponse((r) => r.request().method() === 'PUT');
    await page.getByRole('button', { name: 'Store payslip' }).click();
    assert.equal((await upload).status(), 200);
    await page.getByText('Payslip · ' + today.slice(0, 7) + '-01').waitFor();
    await act('pay', { 'Payment date': today, 'Payment reference': 'Bank transfer 01' }, {
      'Released input': details.statements[0].id,
    });
    await switchTo(f.head);
    await act('eligibility', { 'Reason or supporting evidence': 'Good standing' }, {
      Eligibility: 'eligible',
    });
    await switchTo(f.ops);
    await act('letters');
    await act('close');
    await page.getByText('Closed', { exact: true }).first().waitFor();
    actor = f.employee;
    await page.goto('https://exit.test/my-exit');
    await page.getByText('Paid on ' + today).waitFor();
    const pdf = await page.getByRole('link', { name: 'Download relieving letter' }).evaluate(async (a) => {
      const r = await fetch((a as HTMLAnchorElement).href);
      return { status: r.status, header: new TextDecoder().decode((await r.arrayBuffer()).slice(0, 5)) };
    });
    assert.deepEqual(pdf, { status: 200, header: '%PDF-' });
    await page.getByRole('link', { name: /Download payslip/ }).waitFor();
    const worker = () =>
      out.exports.cronGet(
        new Request('https://exit.test/api/cron/hr-exit-management', {
          headers: { authorization: 'Bearer synthetic-worker' },
        }),
      );
    const processed = await worker();
    assert.equal(processed.status, 200, await processed.text());
    const released = receipts.filter((r) => r.to === 'vendor@example.test');
    assert.equal(released.length, 1);
    assert.match(released[0].attachments[0].content.toString(), /Finance clearance/);
    assert.match(released[0].attachments[1].content.toString(), /Released/);
    assert.ok(receipts.some((r) => r.to === 'asha@example.test'));
    const sent = receipts.length;
    assert.equal((await worker()).status, 200);
    assert.equal(receipts.length, sent);
    assert.deepEqual(errors, []);
    await context.close();
  } finally {
    await browser.close();
    await f.db.close();
  }
});
