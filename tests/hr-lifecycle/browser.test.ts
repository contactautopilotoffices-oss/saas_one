import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { it } from 'node:test';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import postcss from 'postcss';
import tailwind from '@tailwindcss/postcss';
import { indiaDate, transitionCase, type CaseAction, type LifecycleCase } from '../../backend/lib/hr/lifecycle';

it('uses the HR lifecycle forms end to end on desktop and mobile', { timeout: 60_000 }, async () => {
    const bundle = await build({ stdin: { contents: `import React from 'react'; import {createRoot} from 'react-dom/client';
        import Lifecycle from './frontend/components/hr/HRLifecycle';
        createRoot(document.getElementById('root')).render(<Lifecycle orgId="test-org"/>);`, resolveDir: process.cwd(), loader: 'tsx' },
        bundle: true, write: false, format: 'iife', tsconfig: resolve('tsconfig.json'), define: { 'process.env.NODE_ENV': '"production"' } });
    const cssPath = resolve('app/globals.css');
    const { css } = await postcss([tailwind()]).process(readFileSync(cssPath, 'utf8'), { from: cssPath });
    const server = createServer((_request, response) => {
        response.setHeader('Content-Type', 'text/html');
        response.end(`<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">
            <style>${css}</style><main id="root" class="p-4"></main><script>${bundle.outputFiles[0].text.replace(/<\/script/gi, '<\\/script')}</script>`);
    });
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
    let browser;
    try {
        const address = server.address();
        assert.ok(address && typeof address === 'object');
        browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE, headless: true });
        for (const width of [1280, 390]) {
            const page = await browser.newPage({ viewport: { width, height: 920 } });
            const today = indiaDate();
            const employee = { id: 'employee', name: 'Sample Employee', code: 'HR-123' };
            const offer = { id: 'offer', personName: 'Sample Applicant', email: 'applicant@example.test', phone: '9999911111',
                jobTitle: 'Engineer', department: 'IT', location: 'Mumbai', plannedDate: today };
            const date = new Date().toISOString();
            const rows: LifecycleCase[] = [{ id: 'exit', kind: 'offboarding', employee_id: employee.id, stage: 'notice',
                person_name: employee.name, location: 'Mumbai', source_offer_id: null, version: 0, history: [], created_at: date,
                data: { employeeCode: employee.code, requestedDate: today, exitType: 'Resignation', reason: 'HR received notice', clearance: {}, tasks: {} } }];
            await page.route('**/api/hr/lifecycle?*', async route => {
                if (route.request().method() === 'POST') {
                    const body = route.request().postDataJSON();
                    assert.equal(body.offerId, offer.id);
                    assert.equal(body.email, offer.email);
                    const record: LifecycleCase = { id: 'join', kind: 'onboarding', person_name: offer.personName, location: offer.location,
                        stage: 'prejoining', source_offer_id: offer.id, employee_id: null, version: 0, created_at: date, history: [],
                        data: { ...body, documents: {}, tasks: {} } };
                    rows.push(record);
                    return route.fulfill({ json: { case: record } });
                }
                if (route.request().method() === 'PATCH') {
                    const body = route.request().postDataJSON() as { id: string; version: number; command: CaseAction };
                    const record = rows.find(row => row.id === body.id)!;
                    assert.equal(body.version, record.version);
                    Object.assign(record, transitionCase(record, body.command, true, today), { version: record.version + 1 });
                    return route.fulfill({ json: { case: record } });
                }
                return route.fulfill({ json: { cases: rows, employees: [employee], offers: rows.some(row => row.id === 'join') ? [] : [offer], isLead: true, isHr: true, canReadSettlement: true, canManageSettlement: true, canConfirmPayment: false, canSetSettlementDeadline: true } });
            });
            await page.goto(`http://127.0.0.1:${address.port}`);
            await page.getByRole('button', { name: 'Start onboarding' }).click();
            await page.getByLabel('Intake source').selectOption(offer.id);
            await page.getByRole('button', { name: 'Create case' }).click();
            await page.getByRole('heading', { name: offer.personName }).waitFor();
            assert.equal(await page.getByLabel('Case action').locator('option[value=join]').count(), 0);
            await page.getByLabel('Reason or reference').fill('HR reviewed the photograph');
            await page.getByRole('button', { name: 'Verify or reject a document' }).click();
            await page.getByRole('listitem').filter({ hasText: 'Photograph' }).getByText('verified', { exact: true }).waitFor();
            await page.getByRole('button', { name: 'Offboarding', exact: true }).click();
            await page.getByLabel('Notice days').fill('7');
            await page.getByLabel('Acknowledgement or approval reference').fill('Notice entered by HR');
            await page.getByRole('button', { name: 'Record acknowledgement and notice decision' }).click();
            await page.getByLabel('Case action').selectOption('last_day');
            await page.getByLabel('Reason or reference').fill('Confirmed with the manager');
            await page.getByRole('button', { name: 'Confirm or revise last working day' }).click();
            await page.getByRole('heading', { name: 'Department clearance' }).waitFor();
            assert.equal(await page.getByLabel('Case action').locator('option[value=settlement]').count(), 0);
            assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
            const screenshotFolder = process.env.HR_LIFECYCLE_SCREENSHOTS;
            if (screenshotFolder) await page.screenshot({ path: `${screenshotFolder}/hr-lifecycle-${width}.png`, fullPage: true });
            await page.close();
        }
    } finally {
        await browser?.close();
        await new Promise<void>(done => server.close(() => done()));
    }
});
