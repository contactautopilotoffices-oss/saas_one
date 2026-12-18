import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import test from 'node:test';
import { build } from 'esbuild';
import { chromium } from 'playwright';

test('the Candidates profile opens the Pipeline scheduler for the position just added', async () => {
    const bundle = await build({
        stdin: {
            contents: `import React from 'react';
                import { createRoot } from 'react-dom/client';
                import RecordsView from './frontend/components/candidates/RecordsView';
                createRoot(document.getElementById('root')).render(<RecordsView orgId="org" dataVersion={0} onDataChanged={() => {}} />);`,
            resolveDir: process.cwd(), loader: 'tsx',
        },
        bundle: true, write: false, format: 'iife', tsconfig: resolve('tsconfig.json'), define: { 'process.env': '{}' },
    });
    const server = createServer((_req, res) => {
        res.setHeader('Content-Type', 'text/html');
        res.end(`<div id="root"></div><script>${bundle.outputFiles[0].text.replace(/<\/script/gi, '<\\/script')}</script>`);
    });
    await new Promise(done => server.listen(0, '127.0.0.1', done));
    let browser;
    try {
        browser = await chromium.launch({
            executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE
                || ['C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium'].find(existsSync),
        });
        const page = await browser.newPage({ reducedMotion: 'reduce' });
        page.setDefaultTimeout(8_000);
        const errors = [];
        page.on('pageerror', error => { errors.push(error.message); console.error(error.stack); });
        const record = {
            id: 'application', candidateId: 'candidate', fullName: 'Asha Rao', status: 'new', createdAt: '2026-11-30',
            totalExpMonths: null, relevantExpMonths: null, currentInhand: null, expectedInhand: null, noticePeriodDays: null,
        };
        const roles = [
            { id: 'operations', title: 'Operations', status: 'open', interviewRounds: ['Operations round'], filters: {}, prefer: {} },
            { id: 'technology', title: 'Technology', status: 'open', interviewRounds: ['L1', 'Technology round'], filters: {}, prefer: {} },
        ];
        const memberships = [];
        let scheduled;
        await page.route('**/api/hr/exits**', route => route.fulfill({ json: [] }));
        await page.route('**/api/candidates**', route => {
            const url = new URL(route.request().url());
            const path = url.pathname.replace('/api/candidates', '');
            if (path === '') return route.fulfill({ json: { records: [record], total: 1, pageSize: 20 } });
            if (path === '/application') return route.fulfill({ json: { record } });
            if (path === '/application/positions') return route.fulfill({ json: { memberships } });
            if (path === '/positions') return route.fulfill({ json: { positions: roles } });
            const role = roles.find(role => path === `/positions/${role.id}` || path === `/positions/${role.id}/members`);
            if (role && route.request().method() === 'POST') {
                assert.deepEqual(route.request().postDataJSON().applicationIds, [record.id]);
                memberships.push({
                    position: role,
                    member: { id: `member-${role.id}`, stage: 'sourced', stageChangedAt: record.createdAt },
                });
                return route.fulfill({ json: { added: 1, skipped: 0 } });
            }
            if (role) return route.fulfill({ json: { position: role } });
            if (path === '/interviews' && route.request().method() === 'POST') {
                scheduled = route.request().postDataJSON();
                return route.fulfill({ json: { interview: { round: scheduled.round }, sent: [] } });
            }
            return route.fulfill({ json: { views: [], questions: [], sheets: [], actions: [], calls: [], files: [], conflicts: [], stages: [], applications: [], reasons: [], people: [], directory: [], interviews: [] } });
        });
        await page.goto(`http://127.0.0.1:${server.address().port}`);
        await page.getByRole('button', { name: 'Asha Rao', exact: true }).first().click();
        const profile = page.getByRole('dialog', { name: 'Asha Rao' });
        const interviews = profile.getByRole('tab', { name: 'Interviews' });
        await interviews.click();
        await profile.getByText('No interviews yet.', { exact: true }).waitFor();
        const hiring = profile.getByRole('region', { name: 'Hiring process' });
        for (const role of roles) {
            await profile.getByRole('button', { name: 'Add to position', exact: true }).click();
            await profile.getByRole('button', { name: role.title, exact: true }).click();
            await hiring.getByText(role.title, { exact: true }).waitFor();
        }
        assert.equal(await interviews.getAttribute('aria-selected'), 'true');
        assert.deepEqual((await profile.getByRole('tab').allTextContents()).map(text => text.replace(/\d+$/, '').trim()),
            ['Overview', 'Resume', 'Calls', 'Interviews', 'Assignments', 'Approval & Offer', 'Activity']);
        const picker = profile.getByRole('button', { name: 'In 2 positions', exact: true });
        const menu = profile.getByRole('region', { name: 'Assigned positions' });
        await picker.click();
        assert.equal(await menu.getByRole('button', { name: /Technology/ }).getAttribute('aria-pressed'), 'true');
        await menu.getByRole('button', { name: /Operations/ }).click();
        await hiring.getByText('Operations', { exact: true }).waitFor();
        await picker.click();
        await menu.getByRole('button', { name: /Technology/ }).click();
        await hiring.getByText('Technology', { exact: true }).waitFor();
        const schedule = hiring.getByRole('button', { name: 'Schedule interview', exact: true });
        await schedule.click();
        const round = hiring.getByRole('combobox', { name: /^Round/ });
        assert.equal(await round.inputValue(), 'L1');
        await round.selectOption('Technology round');
        await schedule.last().click();
        await hiring.getByText(/Interview scheduled: Technology round/).waitFor();
        assert.equal(scheduled.applicationId, 'application');
        assert.equal(scheduled.positionId, 'technology');
        assert.deepEqual(errors, []);
    } finally {
        await browser?.close();
        await new Promise(done => server.close(done));
    }
});
