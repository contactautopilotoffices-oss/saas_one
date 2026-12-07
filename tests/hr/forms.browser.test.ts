import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import postcss from 'postcss';
import tailwind from '@tailwindcss/postcss';
import { formsFixture } from './forms-fixture';

test('HR publishes two custom forms, collects a mobile response, reviews its sources and controls its share link', { timeout: 120000 }, async t => {
  const welcome = 'Welcome to training registration!';
  const thanks = 'Thank you for registering. HR will confirm your session.';
  const firstPaste = `Training registration\nWelcome message: ${welcome}\nWhich session can you attend? Morning / Afternoon\nConfirmation Message: ${thanks}`;
  const secondPaste = 'Anything we should prepare? Long answer';
  const f = await formsFixture(async req => {
    const text = JSON.parse(req.user).text;
    assert.ok(text === firstPaste || text === secondPaste);
    const first = text === firstPaste;
    return { model: 'test', text: JSON.stringify({ title: first ? 'Training registration' : 'Preparation', description: '',
      welcome_message: first ? welcome : '', thank_you_message: first ? thanks : '',
      questions: [{ label: first ? 'Which session can you attend?' : 'Anything we should prepare?', kind: first ? 'choice' : 'paragraph',
        options: first ? ['Morning','Afternoon'] : [], required: false, scaleMax: 5, lowLabel: '', highLabel: '' }] }) };
  });
  t.after(() => f.db.close());
  const bundle = await build({ bundle: true, write: false, jsx: 'automatic', define: { 'process.env': '{}', 'process.env.NODE_ENV': '"production"' },
    stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
      import {createRoot} from 'react-dom/client';
      import FormsWorkspace from './frontend/components/hr/forms/FormsWorkspace';
      import {PublicFormPage} from './frontend/components/hr/forms/RespondentForm';
      const token = location.pathname.split('/')[2];
      createRoot(document.getElementById('root')).render(location.pathname.startsWith('/f/') ? <PublicFormPage token={token}/> :
        <FormsWorkspace orgId="${f.org}" formId={new URLSearchParams(location.search).get('form')} />);
    ` }, tsconfig: resolve('tsconfig.json') });
  const css = (await postcss([tailwind()]).process((await readFile('app/globals.css', 'utf8'))
    .replace('@import "tailwindcss";', '@import "tailwindcss" source(none);\n@source "../frontend/components/hr/forms";'), { from: resolve('app/globals.css') })).css;
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ||
    ['C:/Program Files/Google/Chrome/Application/chrome.exe','/usr/bin/chromium'].find(existsSync), headless: true });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, permissions: ['clipboard-read','clipboard-write'] });
  await context.route('http://localhost/**', async route => {
    const req = route.request(), url = new URL(req.url());
    if (url.pathname.startsWith('/api/')) {
      const response = await f.dispatch(new Request(req.url(), { method: req.method(), headers: req.headers(), body: req.postData() }));
      return route.fulfill({ status: response.status, contentType: 'application/json', body: await response.text() });
    }
    if (url.pathname === '/bundle.js') return route.fulfill({ contentType: 'text/javascript', body: bundle.outputFiles[0].text });
    if (url.pathname === '/forms.css') return route.fulfill({ contentType: 'text/css', body: css });
    if (url.pathname.endsWith('.png')) return route.fulfill({ path: 'public/autopilot-logo-new.png' });
    return route.fulfill({ contentType: 'text/html', body: '<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/forms.css"><main id="root"></main><script src="/bundle.js"></script>' });
  });
  const page = await context.newPage();
  const errors: string[] = [];
  t.after(() => assert.deepEqual(errors, []));
  page.on('pageerror', e => errors.push(e.message));
  page.setDefaultTimeout(8000);
  await page.goto('http://localhost/hr-forms');
  const create = page.getByRole('button', { name: 'Create form' });
  await create.waitFor();
  assert.equal(await create.evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(88, 126, 133)');
  assert.equal(await page.getByRole('region', { name: 'Organization forms' }).evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(255, 255, 255)');
  await create.click();
  await page.getByLabel('Form title').fill('Shift survey');
  await page.getByLabel('Welcome message').fill('Welcome! Tell us about your shift.');
  await page.getByLabel('Thank-you message').fill('Thank you! HR will review your shift preference.');
  await page.getByRole('textbox', { name: 'Question 1', exact: true }).fill('Preferred shift?');
  await page.getByLabel('Question type').selectOption('choice');
  await page.getByLabel('Options (one per line)').fill('Early\nLate');
  await page.getByLabel('Required').check();
  await page.getByRole('button', { name: 'Add question' }).click();
  await page.getByRole('textbox', { name: 'Question 2', exact: true }).fill('What would help?');
  await page.getByRole('button', { name: 'Preview' }).click();
  await page.getByText('Welcome! Tell us about your shift.', { exact: true }).waitFor();
  await page.getByLabel('Late', { exact: true }).check();
  await page.getByRole('button', { name: 'Test submission' }).click();
  await page.getByRole('heading', { name: 'Preview complete' }).waitFor();
  await page.getByText('Thank you! HR will review your shift preference.', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Back to editor' }).click();
  await page.getByRole('button', { name: 'Publish & share' }).click();
  const link = await page.getByLabel('Respondent link').inputValue();
  await page.getByRole('button', { name: 'Copy link' }).click();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), link);
  const mobile = await context.newPage();
  mobile.on('pageerror', e => errors.push(e.message));
  await mobile.setViewportSize({ width: 390, height: 844 });
  await mobile.goto(link);
  await mobile.getByText('Welcome! Tell us about your shift.', { exact: true }).waitFor();
  assert.equal(await mobile.getByText('Thank you! HR will review your shift preference.', { exact: true }).count(), 0);
  await mobile.getByLabel('Late', { exact: true }).check();
  await mobile.getByLabel('What would help?').fill('Earlier notice for shifts.');
  assert.ok(await mobile.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await mobile.getByRole('button', { name: 'Submit response' }).click();
  await mobile.getByText('Your response was recorded.').waitFor();
  await mobile.getByText('Thank you! HR will review your shift preference.', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Responses (0)' }).click();
  await page.getByRole('button', { name: 'Responses (1)' }).waitFor();
  await page.getByText('1 (100%)', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Analyze responses' }).click();
  await page.getByText('Scheduling', { exact: true }).click();
  await page.getByText('Earlier notice for shifts.', { exact: true }).filter({ visible: true }).waitFor();
  await page.locator('summary').filter({ hasText: /^Response 1 / }).click();
  await page.getByRole('definition').filter({ hasText: 'Earlier notice for shifts.' }).waitFor();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Close responses' }).click();
  await page.getByText('Responses are closed.', { exact: true }).waitFor();
  await mobile.reload();
  await mobile.getByRole('alert').filter({ hasText: /closed/ }).waitFor();
  await page.getByRole('button', { name: 'Reopen responses' }).click();
  assert.equal(await page.getByLabel('Respondent link').inputValue(), link);
  await page.getByRole('link', { name: 'All forms' }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await create.click();
  const paste = page.getByLabel('Paste questions and options');
  const fill = page.getByRole('button', { name: 'Fill with AI' });
  await paste.fill(firstPaste);
  f.failModel(true);
  await fill.click();
  await page.getByRole('alert').filter({ hasText: 'Try again' }).waitFor();
  assert.equal(await paste.inputValue(), firstPaste);
  f.failModel(false);
  await fill.click();
  await page.getByRole('heading', { name: 'Training registration' }).waitFor();
  assert.equal(await page.getByLabel('Options (one per line)').inputValue(), 'Morning\nAfternoon');
  await page.getByRole('textbox', { name: 'Question 1', exact: true }).fill('Choose a training session');
  await paste.fill(secondPaste);
  await fill.click();
  const secondQuestion = page.getByRole('textbox', { name: 'Question 2', exact: true });
  await secondQuestion.waitFor();
  assert.equal(await secondQuestion.inputValue(), 'Anything we should prepare?');
  assert.equal(await page.getByLabel('Question type').nth(1).inputValue(), 'paragraph');
  assert.equal(await page.getByLabel('Form title').inputValue(), 'Training registration');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await page.getByText('Form saved.', { exact: true }).waitFor();
  await page.reload();
  assert.equal(await page.getByRole('textbox', { name: 'Question 1', exact: true }).inputValue(), 'Choose a training session');
  assert.equal(await secondQuestion.inputValue(), 'Anything we should prepare?');
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.equal(await page.getByLabel('Welcome message').inputValue(), welcome);
  assert.equal(await page.getByLabel('Thank-you message').inputValue(), thanks);
  await page.getByRole('link', { name: 'All forms' }).click();
  await page.getByRole('link', { name: /Training registration.*Draft.*0 responses/ }).waitFor();
  await page.getByRole('link', { name: /Shift survey.*1 response/ }).waitFor();
});
