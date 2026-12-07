import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import test from 'node:test';
import tailwind from '@tailwindcss/postcss';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import postcss from 'postcss';

test('candidate invite stays compact and shows the saved job description on demand', { timeout: 90_000 }, async () => {
    const bundle = await build({
        stdin: { contents: `import React from 'react';
          import {createRoot} from 'react-dom/client';
          import InterviewPage from './app/interview/[token]/page';
          createRoot(document.getElementById('root')).render(<InterviewPage params={Promise.resolve({token: 'invite'})}/>);`,
        loader: 'tsx', resolveDir: process.cwd() },
        bundle: true, jsx: 'automatic', write: false, platform: 'browser', format: 'iife', tsconfig: resolve('tsconfig.json'),
    });
    const utilities = (await postcss([tailwind()]).process('@import "tailwindcss" source(none);\n@source "./interview";', { from: resolve('app/globals.css') })).css;
    const forms = await readFile('public/apply/assets/recruitment-forms.css', 'utf8');
    const wordmark = await readFile('public/apply/assets/autopilot-wordmark.png');
    const server = createServer((request, response) => {
        if (request.url === '/apply/assets/autopilot-wordmark.png') {
            response.writeHead(200, { 'Content-Type': 'image/png' }).end(wordmark);
            return;
        }
        if (request.url === '/apply/assets/recruitment-forms.css') {
            response.writeHead(200, { 'Content-Type': 'text/css' }).end(forms);
            return;
        }
        response.writeHead(200, { 'Content-Type': 'text/html' }).end(`<!DOCTYPE html><meta name="viewport" content="width=device-width, initial-scale=1"><style>${utilities}</style><div id="root"></div><script>${bundle.outputFiles[0].text.replace(/<\/script/gi, '<\\/script')}</script>`);
    });
    await new Promise(done => server.listen(0, '127.0.0.1', done));

    const invite = {
        companyName: 'Autopilot Offices', companyAbout: 'We manage enterprise workspaces.', companyProfileUrl: 'https://example.test/company', firstName: 'Asha',
        role: 'Assistant Manager – Operations', location: 'Noida', round: 'L1', when: 'Fri, 4 Dec 2026 at 11:00 am (IST)',
        online: true, joinUrl: 'https://example.test/guest/meeting', venue: null, status: 'scheduled', past: false, rsvp: null, analysisConsent: false,
        guidelines: ['Use earphones', 'Join five minutes early'], summary: 'Lead facilities operations at the Noida workspace.',
        jd: ['Company: Autopilot Offices (ParsvaTech Workspaces Pvt. Ltd.)', 'Website: https://example.test',
            'Reporting To: Director of Operations', 'Experience: 4–8 years', 'Compensation: Commensurate with experience',
            '', '## Key Performance Indicators (KPIs)', 'Client Satisfaction (CSAT): ≥ 90% on quarterly survey',
            '', '## Candidate Profile', '- Graduate degree preferred', '## Skills', '- Project planning', '', 'Additional responsibilities. '.repeat(250)].join('\n'),
    };
    let browser;
    try {
        browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE
            || ['C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium'].find(existsSync) });
        for (const width of [1440, 390]) {
            const page = await browser.newPage({ viewport: { width, height: 900 } });
            const answers = [];
            await page.route('**/api/public/interview/invite', route => {
                if (route.request().method() === 'GET') return route.fulfill({ json: invite });
                const data = route.request().postDataJSON();
                answers.push(data);
                return route.fulfill({ json: { rsvp: data.answer } });
            });
            await page.goto(`http://127.0.0.1:${server.address().port}/interview/invite`);
            await page.getByRole('heading', { name: invite.role }).waitFor();
            const jdButton = page.getByRole('button', { name: 'View job description' });
            await page.getByRole('heading', { name: 'About the company' }).waitFor();
            assert.equal(await page.getByRole('img', { name: invite.companyName }).getAttribute('src'), '/apply/assets/autopilot-wordmark.png');
            assert.equal(await page.getByText('I agree to AI analysis', { exact: false }).count(), 0);
            assert.equal(await page.getByRole('link', { name: 'Join the video call' }).getAttribute('href'), invite.joinUrl);
            assert.equal(await page.getByRole('heading', { name: 'Candidate Profile' }).isVisible(), false);
            const height = await page.evaluate(() => document.documentElement.scrollHeight);
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
            if (width === 1440) assert.ok(height <= 900, 'the collapsed invite fits the desktop viewport');
            await jdButton.click();
            const dialog = page.getByRole('dialog', { name: 'Job description' });
            await dialog.getByRole('heading', { name: 'Candidate Profile' }).waitFor();
            assert.equal(await dialog.getByRole('definition').filter({ hasText: /^Director of Operations$/ }).isVisible(), true);
            assert.equal(await dialog.getByRole('definition').filter({ hasText: /^4–8 years$/ }).isVisible(), true);
            assert.equal(await dialog.getByText(invite.companyAbout).count(), 0);
            const download = dialog.getByRole('button', { name: 'Download PDF' });
            assert.equal(await download.evaluate(el => getComputedStyle(el).borderTopColor), 'rgb(8, 127, 156)');
            assert.equal(await dialog.getByRole('heading', {name:'Skills'}).evaluate(el => getComputedStyle(el).color), 'rgb(8, 127, 156)');
            assert.equal(await dialog.getByText('Project planning', {exact:true}).evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(232, 245, 248)');
            assert.ok(await download.evaluate(el => el.getBoundingClientRect().right <= window.innerWidth));
            await page.route('**/api/public/interview/invite/jd', route => route.fulfill({ status: 503 }));
            await download.click();
            await dialog.getByRole('alert').waitFor();
            await page.route('**/api/public/interview/invite/jd', route => route.fulfill({ contentType: 'application/pdf', body: '%PDF-1.7\n' }));
            const [file] = await Promise.all([page.waitForEvent('download'), download.click()]);
            assert.equal(file.suggestedFilename(), invite.role + ' - JD.pdf');
            assert.equal(await dialog.isVisible(), true);
            assert.equal(await dialog.getByText('≥ 90% on quarterly survey', { exact: true }).count(), 1);
            assert.equal(await page.evaluate(() => document.documentElement.scrollHeight), height);
            await page.keyboard.press('Escape');
            await dialog.waitFor({ state: 'hidden' });
            assert.ok(await jdButton.evaluate(button => button === document.activeElement));
            await page.getByRole('button', { name: 'Yes, I will attend' }).click();
            await page.getByText('Attendance confirmed.', { exact: false }).waitFor();
            await page.getByRole('button', { name: 'No, I cannot' }).click();
            await page.getByLabel('Tell us why, or a better time (optional)').fill('Can I join later?');
            await page.getByRole('button', { name: 'Send: I cannot attend' }).click();
            await page.getByText('The recruiter will be in touch.', { exact: false }).waitFor();
            assert.deepEqual(answers, [{ answer: 'yes' }, { answer: 'no', note: 'Can I join later?' }]);
            await page.close();
        }
    } finally {
        await browser?.close();
        await new Promise(done => server.close(done));
    }
});
