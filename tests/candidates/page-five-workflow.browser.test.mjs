import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { build } from 'esbuild';
import { chromium } from 'playwright';

test('role round plan, available slots and manager Hold/selection work on desktop and phone', { timeout: 60000 }, async () => {
    const bundle = await build({ stdin: { contents: `import React from 'react'; import {createRoot} from 'react-dom/client';
import PositionForm from './frontend/components/candidates/PositionForm';
import {ScheduleInterviewForm} from './frontend/components/candidates/InterviewScheduler';
import HiringManagerCandidates from './frontend/components/recruitment/HiringManagerCandidates';
import {CandidateOffers} from './frontend/components/candidates/OffersView';
import {DEFAULT_STAGES} from './backend/lib/candidates/stage-list';
import {UiProvider} from './frontend/components/candidates/ui';
const position={id:'position',title:'Engineer',department:'Operations',location:'Mumbai',status:'open',interviewRounds:['Manager','HR'],filters:{expMin:0,expMax:1},prefer:{},openings:1,approvedRequest:{openings:1,hasExperience:true}};
const record={id:'application',candidateId:'candidate',fullName:'Candidate'};
createRoot(document.getElementById('root')).render(<UiProvider value={{notify(){},reportError(){}}}>{location.pathname==='/position' ? <PositionForm open orgId="org" position={position} onClose={()=>{}} onSaved={()=>{}}/> : location.pathname==='/slots' ? <ScheduleInterviewForm orgId="org" position={position} record={record} member={{stage:'l1_pending'}} stages={DEFAULT_STAGES} onCancel={()=>{}} onSaved={()=>{}}/> : location.pathname==='/offer' ? <CandidateOffers orgId="org" record={record} interviews={[{id:'interview',positionId:'position',positionTitle:'Engineer',status:'done',scorecards:[]}]}/> : <HiringManagerCandidates orgId="org"/>}</UiProvider>);`, resolveDir: process.cwd(), loader: 'tsx' },
        bundle: true, write: false, format: 'iife', tsconfig: resolve('tsconfig.json'), define: { 'process.env': '{}' },
        plugins: [{ name: 'skip-recording-ui', setup(builder) {
            builder.onResolve({ filter: /^(next\/dynamic|.*\/(VideoCall|MeetingRecorder|MeetingReview|CallInsightsView))$/ }, args => ({ path: args.path, namespace: 'stub' }));
            builder.onLoad({ filter: /.*/, namespace: 'stub' }, ({ path }) => ({ contents: path === 'next/dynamic' ? 'export default ()=>()=>null' : 'export default ()=>null; export const CandidateOffers=()=>null;' }));
        } }],
    });
    const server = createServer((_request, response) => {
        response.setHeader('Content-Type', 'text/html');
        response.end(`<div id="root"></div><script>${bundle.outputFiles[0].text.replace(/<\/script/gi, '<\\/script')}</script>`);
    });
    await new Promise(done => server.listen(0, '127.0.0.1', done));
    let browser;
    try {
        browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || ['C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium'].find(existsSync) });
        for (const width of [1440, 390]) {
            const page = await browser.newPage({ viewport: { width, height: 1000 }, reducedMotion: 'reduce' });
            page.setDefaultTimeout(5000);
            let saved;
            await page.route('**/api/**', route => {
                if (new URL(route.request().url()).pathname.endsWith('/positions/read')) return route.fulfill({ json: {
                    aiParsed: true, notices: [], draft: {
                        title: 'Senior Designer', department: 'Creative', location: 'Delhi', openings: 5,
                        designation: 'M2', employmentType: 'contract', expMinYears: 5, expMaxYears: 8, priority: 'normal',
                        mustHaves: [], niceToHaves: [], tools: ['Figma'], prefer: { roles: ['Senior Designer'], locations: ['Delhi'] },
                        jdText: 'Contract design role.', jdFileName: 'role.pdf',
                    },
                } });
                if (route.request().method() !== 'GET') {
                    saved = route.request().postDataJSON();
                    return route.fulfill({ json: { ok: true, position: { id: 'position' } } });
                }
                if (route.request().url().includes('slots=1')) return route.fulfill({ json: { slots: ['2026-12-01T11:00'] } });
                if (route.request().url().includes('/candidates/offers')) return route.fulfill({ json: { offers: [], canManageOffers: true } });
                if (route.request().url().includes('hiring-manager')) return route.fulfill({ json: { positions: [{ id: 'position', title: 'Engineer', status: 'open', candidates: [{ memberId: 'member', name: 'Candidate', stage: 'on_hold', stageName: 'On hold', reviewStage: 'final_select', canDecide: true, interviews: [] }] }] } });
                return route.fulfill({ json: { people: [] } });
            });
            const base = `http://127.0.0.1:${server.address().port}`;
            await page.goto(`${base}/position`);
            await page.getByRole('button', { name: 'Paste a JD', exact: true }).click();
            await page.getByLabel('Job description text').fill('Contract design role.');
            await page.getByRole('button', { name: 'Fill in from the JD' }).click();
            await page.getByText('Filled in from the JD.', { exact: false }).waitFor();
            assert.equal(await page.getByLabel(/^Title/).inputValue(), 'Engineer');
            assert.equal(await page.getByLabel(/^Department/).inputValue(), 'Operations');
            assert.equal(await page.getByLabel(/^Location/).inputValue(), 'Mumbai');
            assert.equal(await page.getByLabel(/^Openings/).inputValue(), '1');
            assert.equal(await page.getByLabel(/^Designation/).inputValue(), 'M2');
            await page.getByLabel('Required interview rounds').fill('Manager\nHR\nDirector');
            await page.getByRole('button', { name: 'Save changes', exact: true }).click();
            await page.waitForFunction(() => !document.querySelector('button[disabled]'));
            assert.deepEqual(saved.interviewRounds, ['Manager', 'HR', 'Director']);
            assert.deepEqual([saved.title, saved.department, saved.location, saved.openings], ['Engineer', 'Operations', 'Mumbai', 1]);
            assert.deepEqual([saved.filters.expMin, saved.filters.expMax, saved.prefer.locations], [0, 1, undefined]);
            await page.goto(`${base}/slots`);
            await page.getByRole('button', { name: 'Find available 60-minute slots' }).click();
            await page.getByRole('button', { name: /Tue.*1 Dec.*11:00/ }).click();
            assert.equal(await page.locator('input[type="datetime-local"]').inputValue(), '2026-12-01T11:00');
            assert.equal(await page.getByRole('combobox', { name: /^Round/ }).inputValue(), 'Manager');
            await page.goto(`${base}/manager`);
            await page.locator('summary').click();
            await page.getByRole('button', { name: 'Record review' }).click();
            await page.getByRole('combobox', { name: /^Decision/ }).selectOption('hold');
            await page.getByLabel('Feedback', { exact: true }).fill('Discuss joining date');
            await page.getByRole('button', { name: 'Save review', exact: true }).click();
            await page.getByRole('dialog').waitFor({ state: 'hidden' });
            assert.equal(saved.decision, 'hold');
            await page.getByRole('button', { name: 'Record review' }).click();
            await page.getByRole('combobox', { name: /^Decision/ }).selectOption('select');
            const select = page.getByRole('button', { name: 'Select and start offer approval' });
            assert.equal(await select.isDisabled(), true);
            await page.getByLabel('Proposed annual CTC').fill('650000');
            await select.click();
            await page.getByRole('dialog').waitFor({ state: 'hidden' });
            assert.equal(saved.proposedCtc, 650000);
            await page.goto(`${base}/offer`);
            await page.getByText(/The hiring manager then selects/).waitFor();
            assert.equal(await page.getByRole('button', { name: 'Select and make an offer' }).count(), 0);
            await page.close();
        }
    } finally {
        await browser?.close();
        await new Promise(done => server.close(done));
    }
});
