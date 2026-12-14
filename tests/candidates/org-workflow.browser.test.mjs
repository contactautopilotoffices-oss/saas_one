import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import postcss from 'postcss';
import tailwind from '@tailwindcss/postcss';
import { build } from 'esbuild';
import { chromium } from 'playwright';

test('Tech can preview, discard and save a company directory and its notification matrix', async () => {
  const bundle = await build({
    stdin: {
      contents: `import React from 'react';import {createRoot} from 'react-dom/client';
      import Settings from './frontend/components/admin/HrWorkflowSettings';
      import Approvals from './frontend/components/candidates/ApprovalSettings';
      import { defaultForm } from './backend/lib/candidates/request-form';
      window.defaultForm = defaultForm;
      createRoot(document.querySelector('main')).render(<Settings orgId="company" approvalSettings={<Approvals orgId="company"/>}/>);`,
      loader: 'tsx',
      resolveDir: process.cwd(),
    },
    bundle: true,
    write: false,
    platform: 'browser',
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
  });
  const styles = (await readFile('app/globals.css', 'utf8')).replace(
    '@import "tailwindcss";',
    '@import "tailwindcss" source(none);\n@source "../frontend/components/admin";\n@source "../frontend/components/candidates";\n@source "../frontend/components/recruitment/workspace";',
  );
  const { css } = await postcss([tailwind()]).process(styles, { from: resolve('app/globals.css') });
  const browser = await chromium.launch({
    executablePath:
      process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ||
      ['C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium'].find(existsSync),
  });
  try {
    const page = await browser.newPage();
    const out = process.env.REQUISITION_SCREENSHOTS;
    if (out) await mkdir(out, {recursive:true});
    const snap = async (file) => { if (out) await page.screenshot({path:resolve(out,file),fullPage:true}); };
    const errors = [];
    page.on('pageerror', (err) => errors.push(err.message));
    const people = Array.from({ length: 250 }, (_, i) => ({
      id: 'p' + i,
      user_id: 'u' + i,
      name: 'Employee ' + i,
      department: i % 2 ? 'Engineering' : 'Design',
      designation: 'Analyst',
      code: 'E' + i,
      manager_id: i ? 'p0' : null,
      manager_hint: null,
      login_active: true,
      hr_eligible: i === 12 || i === 8,
      director: false,
    }));
    let snapshot = { people, revision: 'a'.repeat(32), grants: [], hrReviewerIds: ['u8'], heads: [], rules: null },
      writes = 0;
    let formSnapshot, formWrites = 0;
    let channelSnapshot = {settings:{},version:0};
    const directors = ['Saniel Golechha','Rushabh Shah'].map((name,i)=>({id:'director'+i,name,role:'staff',department:'Management'}));
    await page.route('http://app.test/**', async (route) => {
      const path = new URL(route.request().url()).pathname;
      if(path === '/api/recruitment/settings') return route.fulfill({json:{canConfigure:true,
        config:{hrHead:{userId:null,backupUserId:null},director:{userId:null,backupUserId:null},directorCtcLevel:1200000,targetDays:21},
        pools:{hr:[],directors}}});
      if (path === '/api/recruitment/notification-settings') {
        if (route.request().method() === 'PATCH') {
          const body = route.request().postDataJSON();
          assert.equal(body.version, channelSnapshot.version);
          channelSnapshot = {settings:body.settings,version:body.version+1};
        }
        return route.fulfill({json:channelSnapshot});
      }
      if (path === '/api/recruitment/form-settings') {
        if (!formSnapshot) formSnapshot={settings:await page.evaluate(()=>window.defaultForm),version:0};
        if (route.request().method()==='PATCH'){
          const body=route.request().postDataJSON();
          assert.equal(body.version,formSnapshot.version);
          formSnapshot={settings:body.settings,version:body.version+1};
          formWrites++;
        }
        return route.fulfill({json:formSnapshot});
      }
      if (route.request().url().includes('/api/recruitment/org-workflow')) {
        if (route.request().method() === 'PATCH') {
          const { changes } = route.request().postDataJSON();
          writes++;
          assert.equal(changes.people[0].id, 'p12');
          assert.equal(changes.people[0].canRaise, true);
          assert.equal(changes.people[0].managerId, 'p1');
          assert.deepEqual(changes.rules.raised.director, ['app']);
          assert.deepEqual(changes.hrReviewerIds, ['u8', 'u12']);
          snapshot = {
            ...snapshot,
            people: people.map((p) => (p.id === 'p12' ? { ...p, manager_id: 'p1' } : p)),
            grants: ['u12'],
            hrReviewerIds: changes.hrReviewerIds,
            rules: changes.rules,
          };
        }
        return route.fulfill({ json: snapshot });
      }
      return route.fulfill({
        contentType: 'text/html',
        body: '<meta name="viewport" content="width=device-width"><main></main>',
      });
    });
    await page.goto('http://app.test/');
    await page.addStyleTag({ content: css });
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    const panel = page.locator('[data-hr-workflow]');
    assert.equal(
      await panel.evaluate((el) => getComputedStyle(el).getPropertyValue('--primary').trim()),
      '#087f9c',
    );
    await page.getByRole('button', { name: 'Employee 12', exact: true }).click();
    const grant = page.getByRole('switch', { name: 'Can raise hiring requests' });
    const reviewer = page.getByRole('switch', { name: 'HR requisition approver' });
    await reviewer.check();
    await grant.check();
    await page.getByRole('button', { name: 'Discard', exact: true }).click();
    assert.equal(await grant.isChecked(), false);
    assert.equal(await reviewer.isChecked(), false);
    await reviewer.check();
    await page.getByLabel('Reports to').selectOption('p1');
    await grant.check();
    await page.getByRole('button', { name: 'Teams', exact: true }).click();
    await page.getByRole('button', { name: 'Reporting tree', exact: true }).click();
    await page.getByRole('button', { name: 'Notifications', exact: true }).click();
    await page.getByRole('checkbox', { name: 'Directors Email', exact: true }).uncheck();
    assert.equal(await page.getByRole('checkbox', { name: 'Directors In-app', exact: true }).isDisabled(), true);
    assert.equal(writes, 0);
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await page.getByRole('status').filter({hasText:'All changes saved'}).waitFor();
    assert.equal(writes, 1);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole('button', { name: 'Organisation', exact: true }).click();
    await page.getByRole('textbox', { name: 'Search employees' }).fill('E12');
    await page.getByRole('heading', { name: 'Employee 12', exact: true }).waitFor();
    assert.equal(await grant.isChecked(), true);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.setViewportSize({width:1440,height:940});
    await page.getByRole('button',{name:'Form settings',exact:true}).click();
    const editor=page.getByRole('region',{name:'Requisition form settings'});
    const label=editor.getByRole('textbox',{name:'Label for location'});
    await label.waitFor();
    await snap('01-form-settings.png');
    await label.fill('Work city');
    await editor.getByRole('button',{name:'Discard'}).click();
    assert.equal(await label.inputValue(),'City');
    await label.fill('Work city');
    await editor.getByRole('button',{name:'Move Work city up'}).click();
    await editor.getByRole('button',{name:'Industry',exact:true}).click();
    await editor.getByLabel('Paste options').fill('Retail\nCommercial Property Services\nWorkplace Operations\nworkplace operations');
    await editor.getByText('2 to add',{exact:true}).waitFor();
    assert.equal(formWrites,0);
    await snap('02-dropdown-import.png');
    await editor.getByRole('button',{name:'Save',exact:true}).click();
    await editor.getByText('All changes saved',{exact:true}).waitFor();
    assert.equal(formWrites,1);
    assert.deepEqual(formSnapshot.settings.industry.slice(-2),['Commercial Property Services','Workplace Operations']);
    assert.equal(formSnapshot.settings.fields[1].label,'Work city');
    await page.setViewportSize({width:390,height:844});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await page.setViewportSize({width:1440,height:940});
    await page.getByRole('button',{name:'Notifications',exact:true}).click();
    const channels = page.getByRole('region',{name:'HRMS notification channels'});
    const toggle = channels.getByRole('switch',{name:'Sent back for changes Email',exact:true});
    await toggle.click();
    assert.equal(channelSnapshot.version,0);
    await channels.getByRole('button',{name:'Discard',exact:true}).click();
    assert.equal(await toggle.getAttribute('aria-checked'),'true');
    await toggle.click();
    await channels.getByRole('button',{name:'Save channels'}).click();
    await channels.getByText('Channel settings saved').waitFor();
    assert.deepEqual(channelSnapshot.settings,{request_sent_back:['email']});
    if(out) await channels.screenshot({path:resolve(out,'hrms-notification-channels.png')});
    const primary=page.locator('#appr-director-userId'), backup=page.locator('#appr-director-backupUserId');
    await primary.selectOption('director0');
    await backup.selectOption('director1');
    await primary.scrollIntoViewIfNeeded();
    const directorCard=primary.locator('xpath=ancestor::*[.//select[@id="appr-director-backupUserId"]][1]/..');
    if(out)await directorCard.screenshot({path:resolve(out,'04-director-picker.png')});
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
