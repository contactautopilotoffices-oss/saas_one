import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import postcss from 'postcss';
import tailwind from '@tailwindcss/postcss';

test('HR records an exit and clears an asset, while task owners see only their work', { timeout: 90000 }, async () => {
    const bundle = await build({
        stdin: { contents: `import React from 'react'; import {createRoot} from 'react-dom/client';
            import ExitManagement from './frontend/components/hr/ExitManagement';
            createRoot(document.getElementById('root')).render(<ExitManagement orgId="test-org" />);`,
            resolveDir: process.cwd(), loader: 'tsx' },
        bundle: true, write: false, format: 'iife', tsconfig: resolve('tsconfig.json'), define: { 'process.env': '{}' },
    });
    const css = (await postcss([tailwind()]).process((await readFile('app/globals.css', 'utf8'))
        .replace('@import "tailwindcss";', '@import "tailwindcss" source(none);\n@source "../frontend/components";'),
    { from: resolve('app/globals.css') })).css;
    const server = createServer((_request, response) => {
        response.setHeader('Content-Type', 'text/html');
        response.end(`<meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><div id="root"></div><script>${bundle.outputFiles[0].text.replace(/<\/script/gi, '<\\/script')}</script>`);
    });
    await new Promise(done => server.listen(0, '127.0.0.1', done));
    const config = { reasons: ['Resignation'], questions: [], shortNoticeQuestions: ['Reason for shorter notice?'], feedbackQuestions: ['What could improve?'] };
    const today = '2026-12-04';
    const people = [
        { id: 'profile', user_id: 'employee', first_name: 'Asha', last_name: 'Rao', employee_code: 'E001', reporting_manager_id: 'hr' },
        { id: 'asset-profile', user_id: 'asset-owner', first_name: 'Dev', last_name: 'Shah', employee_code: 'E002', reporting_manager_id: null },
    ];
    const screenshots = process.env.EXIT_SCREENSHOTS;
    if (screenshots) await mkdir(screenshots, { recursive: true });
    let browser;
    try {
        browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE
            || ['C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium'].find(existsSync) });
        for (const width of [1440, 390]) {
            const hr = width === 1440;
            const page = await browser.newPage({ viewport: { width, height: 1000 }, reducedMotion: 'reduce' });
            const errors = [];
            page.on('pageerror', error => errors.push(error.message));
            page.setDefaultTimeout(6000);
            const row = { id: 'exit', employee_name: 'Asha Rao', employee_code: 'E001', employee_user_id: 'employee', manager_user_id: 'hr',
                source: 'resignation', status: hr ? 'pending' : 'active', submitted_on: today, last_working_day: null, revision: 0 };
            const tasks = hr ? [] : [{ id: 'feedback', exit_id: row.id, label: 'Exit interview', kind: 'feedback', assignee_id: 'interviewer',
                notify_on: today, due_on: today, questions: config.feedbackQuestions }];
            let hasCase = !hr;
            let savedAsset;
            await page.route('**/api/hr/exit-management**', async route => {
                const req = route.request();
                const url = new URL(req.url());
                if (req.method() === 'GET') {
                    return route.fulfill({ json: url.searchParams.has('caseId') ? { row, tasks }
                        : { userId: hr ? 'hr' : 'interviewer', canManage: hr, canManageAccess: hr, today, config,
                            cases: hr && hasCase ? [row] : [], assigned: hr ? [] : tasks, people: hr ? people : [] } });
                }
                const input = req.postDataJSON();
                if (input.action === 'resign') {
                    hasCase = true;
                    assert.deepEqual(input.shortAnswers, ['New employer needs an earlier start']);
                    row.resignation = { letter: input.letter, fullNotice: input.fullNotice, answers: [], shortAnswers: [
                        { question: config.shortNoticeQuestions[0], answer: input.shortAnswers[0] },
                    ] };
                }
                if (input.action === 'decide') row.status = 'active';
                if (input.action === 'details') Object.assign(row, { last_working_day: input.lastWorkingDay, reason: input.reason, access_through: input.accessThrough });
                if (input.action === 'task_add') tasks.push({ id: 'asset', exit_id: row.id, label: input.label, kind: input.kind,
                    assignee_id: input.assigneeId, notify_on: input.notifyOn, due_on: input.dueOn, questions: [] });
                if (input.action === 'task_done') {
                    const task = tasks.find(t => t.id === input.taskId);
                    task.completed_at = today;
                    task.result = task.kind === 'asset' ? { outcome: input.outcome, chargePaise: input.chargePaise, note: input.note }
                        : { feedback: [{ question: config.feedbackQuestions[0], answer: input.answers[0] }] };
                    if (task.kind === 'asset') savedAsset = input;
                }
                row.revision++;
                return route.fulfill({ json: { caseId: row.id } });
            });
            await page.goto(`http://127.0.0.1:${server.address().port}`);
            if (hr) {
                await page.getByRole('button', { name: 'Initiate exit', exact: true }).click();
                const initiate = page.getByRole('dialog', { name: 'Initiate exit', exact: true });
                await initiate.getByLabel('Employee', { exact: true }).selectOption('profile');
                await initiate.getByLabel('Resignation letter', { exact: true }).fill('Please accept my resignation.');
                await initiate.getByLabel('Will the employee serve the full notice period?', { exact: true }).selectOption('no');
                await initiate.getByLabel('Reason for shorter notice?', { exact: true }).fill('New employer needs an earlier start');
                await initiate.getByRole('button', { name: 'Send for manager approval', exact: true }).click();
                await page.getByRole('button', { name: 'Clearances', exact: true }).click();
                await page.getByText('Clearances open after the manager approves the resignation.').waitFor();
                await page.getByRole('button', { name: 'Employee Information', exact: true }).click();
                await page.getByRole('button', { name: 'Approve resignation', exact: true }).click();
                await page.getByLabel('Exit reason', { exact: true }).selectOption('Resignation');
                await page.getByLabel('Last working day', { exact: true }).fill(today);
                await page.getByLabel('Keep organization access through', { exact: true }).fill(today);
                await page.getByRole('button', { name: 'Save exit details', exact: true }).click();
                await page.getByRole('button', { name: 'Clearances', exact: true }).click();
                await page.getByLabel('Task type', { exact: true }).selectOption('asset');
                await page.getByLabel('Asset name or code', { exact: true }).fill('Company laptop');
                await page.getByLabel('Asset manager', { exact: true }).selectOption('asset-owner');
                await page.getByRole('button', { name: 'Assign task', exact: true }).click();
                await page.getByRole('button', { name: 'Record recovery', exact: true }).click();
                await page.getByLabel('Asset condition', { exact: true }).selectOption('damaged');
                await page.getByLabel('Recovery amount (₹)', { exact: true }).fill('125.50');
                await page.getByLabel('Notes', { exact: true }).fill('Damaged display');
                await page.getByRole('button', { name: 'Save result', exact: true }).click();
                await page.getByText('Asset recovery deductions recorded:', { exact: false }).getByText('₹125.50').waitFor();
                assert.equal(savedAsset.chargePaise, 12550);
            } else {
                await page.getByRole('button', { name: 'Open assignment', exact: true }).click();
                assert.equal(await page.getByRole('button', { name: 'Manage exits', exact: true }).count(), 0);
                assert.equal(await page.getByRole('button', { name: 'Initiate exit', exact: true }).count(), 0);
                await page.getByRole('button', { name: 'Submit feedback', exact: true }).click();
                await page.getByLabel('What could improve?', { exact: true }).fill('Clearer shift handovers.');
                await page.getByRole('button', { name: 'Save result', exact: true }).click();
                await page.getByText('Clearer shift handovers.', { exact: true }).waitFor();
            }
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `fits ${width}px`);
            assert.deepEqual(errors, []);
            if (screenshots) await page.screenshot({ path: `${screenshots}/exit-${width}.png`, fullPage: true });
            await page.close();
        }
    } finally {
        await browser?.close();
        await new Promise(done => server.close(done));
    }
});
