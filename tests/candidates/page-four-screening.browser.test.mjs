import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { build } from 'esbuild';
import { chromium } from 'playwright';

test('HR starts screening, edits the checklist and advances in place on desktop and mobile', { timeout: 60000 }, async () => {
    const bundle = await build({ stdin: { contents: `import React from 'react'; import {createRoot} from 'react-dom/client';
import ScreeningPanel from './frontend/components/candidates/ScreeningPanel';
import {UiProvider} from './frontend/components/candidates/ui';
createRoot(document.getElementById('root')).render(<UiProvider value={{notify(){},reportError(){}}}><ScreeningPanel orgId="org" record={{id:'application',candidateId:'candidate'}} onSendApplication={id => { window.sentForPosition = id; }} /></UiProvider>);`,
        resolveDir: process.cwd(), loader: 'tsx' }, bundle: true, write: false, format: 'iife', tsconfig: resolve('tsconfig.json'), define: { 'process.env': '{}' } });
    const server = createServer((_request, response) => {
        response.setHeader('Content-Type', 'text/html');
        response.end(`<div id="root"></div><script>${bundle.outputFiles[0].text.replace(/<\/script/gi, '<\\/script')}</script>`);
    });
    await new Promise(done => server.listen(0, '127.0.0.1', done));
    let browser;
    try {
        browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || ['C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium'].find(existsSync) });
        for (const width of [1440, 390]) {
            const page = await browser.newPage({ viewport: { width, height: 820 } });
            page.setDefaultTimeout(5000);
            let review = null;
            let saved;
            let stage = 'sourced', items = null, version = 0;
            await page.route('**/positions/position/members/member', route => {
                const body = route.request().postDataJSON();
                assert.equal(body.expectedStage, stage);
                stage = body.stage;
                return route.fulfill({json: {member: {stage}}});
            });
            await page.route('**/api/candidates/screening**', route => {
                if (route.request().method() === 'POST') {
                    saved = route.request().postDataJSON();
                    if (saved.action === 'save_checklist') {
                        assert.equal(saved.version, version++);
                        items = saved.items;
                        return route.fulfill({json: {version}});
                    }
                    review = { ...saved, at: '2026-11-29T09:00:00Z', byName: 'Recruiter', memberId: 'member' };
                    return route.fulfill({ json: { result: { status: 'reviewed' } } });
                }
                return route.fulfill({ json: { questions: [{id: 'city', label: 'City'}], views: [{ memberId: 'member', stage, open: true, screeningStage: 'screening_pending', nextStages: [{key: 'l1_pending', name: 'Hiring Manager'},{key:'l2_pending',name:'Assignment'}], checklist: items, version, positionId: 'position', positionTitle: 'Engineer', review,
                    screening: { id: 'screening', status: 'answered', answers: {}, answeredAt: '2026-11-29T08:00:00Z' } }] } });
            });
            await page.goto(`http://127.0.0.1:${server.address().port}`);
            const button = page.getByRole('button', { name: 'Save screening note', exact: true });
            await button.waitFor();
            assert.equal(await button.isDisabled(), true);
            await page.getByText('Screening note missing', { exact: true }).waitFor();
            assert.equal(await page.getByLabel(/annual CTC/).count(), 0);
            await page.getByRole('button', { name: 'Send job application', exact: true }).click();
            assert.equal(await page.evaluate(() => window.sentForPosition), 'position');
            assert.equal(saved, undefined);
            await page.getByLabel('Screening review note').fill('Reviewed answers and phone screening');
            await button.click();
            await page.getByText('Completed', { exact: true }).waitFor();
            assert.deepEqual(saved, { orgId: 'org', applicationId: 'application', positionId: 'position', action: 'complete_review', note: 'Reviewed answers and phone screening' });
            assert.equal(await page.getByLabel('Screening review note').inputValue(), saved.note);
            await page.getByRole('button', {name: 'Start screening'}).click();
            await page.getByLabel('Answer to City').fill('Mumbai');
            // Answering ticks the question and fills the progress bar.
            assert.equal(await page.getByRole('button', {name: 'Asked: City'}).getAttribute('aria-pressed'), 'true');
            assert.equal(await page.getByRole('progressbar', {name: 'Screening progress'}).getAttribute('aria-valuenow'), '1');
            await page.getByRole('button', {name: 'Add question'}).click();
            await page.getByLabel('New question').fill('Availability');
            await page.getByLabel('New question').press('Enter');
            await page.getByRole('button', {name: 'Asked: City'}).click();
            const tickAll = page.getByRole('button', {name: 'Tick all'});
            await tickAll.click();
            assert.equal(await page.getByText('2 of 2 asked').count(), 1);
            assert.equal(await tickAll.isDisabled(), true);
            assert.equal(await page.getByLabel('Answer to City').inputValue(), 'Mumbai');
            assert.equal(await page.getByRole('button', {name: 'Asked: Availability'}).getAttribute('aria-pressed'), 'true');
            await page.getByRole('button', {name: 'More for Availability'}).click();
            await page.getByRole('menuitem', {name: 'Rename question'}).click();
            await page.getByLabel('Question text').fill('Notice period');
            await page.getByLabel('Question text').press('Enter');
            await page.getByRole('button', {name: 'More for Notice period'}).click();
            await page.getByRole('menuitem', {name: 'Remove question'}).click();
            assert.equal(await page.getByLabel('Answer to Notice period').count(), 0);
            await page.getByLabel('After screening').selectOption(width === 390 ? 'l2_pending' : 'l1_pending');
            await page.getByRole('button', {name: 'Mark screening done'}).click();
            await page.getByText('Mumbai', {exact: true}).waitFor();
            assert.equal(stage, width === 390 ? 'l2_pending' : 'l1_pending');
            assert.deepEqual(items, [{id:'city', label:'City', asked:true, answer:'Mumbai'}]);
            await page.close();
        }
    } finally {
        await browser?.close();
        await new Promise(done => server.close(done));
    }
});
