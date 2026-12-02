import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { build } from 'esbuild';
import { chromium } from 'playwright';

test('recruiter can send the application before saving an optional screening note', { timeout: 60000 }, async () => {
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
            await page.route('**/api/candidates/screening**', route => {
                if (route.request().method() === 'POST') {
                    saved = route.request().postDataJSON();
                    review = { ...saved, at: '2026-11-29T09:00:00Z', byName: 'Recruiter', memberId: 'member' };
                    return route.fulfill({ json: { result: { status: 'reviewed' } } });
                }
                return route.fulfill({ json: { questions: [], views: [{ positionId: 'position', positionTitle: 'Engineer', review,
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
            await page.close();
        }
    } finally {
        await browser?.close();
        await new Promise(done => server.close(done));
    }
});
