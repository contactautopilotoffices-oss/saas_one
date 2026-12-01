import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { build } from 'esbuild';
import { chromium } from 'playwright';

test('selection, approval, salary discussion and LOI controls work on desktop and phone', { timeout: 60000 }, async () => {
    const bundle = await build({ stdin: { contents: `import React from 'react'; import {createRoot} from 'react-dom/client';
import PositionForm from './frontend/components/candidates/PositionForm';
import {ScheduleInterviewForm} from './frontend/components/candidates/InterviewScheduler';
import HiringManagerCandidates from './frontend/components/recruitment/HiringManagerCandidates';
import {CandidateOffers} from './frontend/components/candidates/OffersView';
import CandidateApproval from './frontend/components/candidates/CandidateApproval';
import {DEFAULT_STAGES} from './backend/lib/candidates/stage-list';
import {UiProvider} from './frontend/components/candidates/ui';
const position={id:'position',title:'Engineer',department:'Operations',location:'Mumbai',status:'open',interviewRounds:['Manager','HR'],filters:{expMin:0,expMax:1},prefer:{},openings:1,approvedRequest:{openings:1,hasExperience:true}};
const record={id:'application',candidateId:'candidate',fullName:'Candidate',email:'candidate@example.test'};
createRoot(document.getElementById('root')).render(<UiProvider value={{notify(){},reportError(){}}}>{location.pathname==='/position' ? <PositionForm open orgId="org" position={position} onClose={()=>{}} onSaved={()=>{}}/> : location.pathname==='/slots' ? <ScheduleInterviewForm orgId="org" position={position} record={record} member={{stage:'l1_pending'}} stages={DEFAULT_STAGES} onCancel={()=>{}} onSaved={()=>{}}/> : location.pathname==='/offer' ? <CandidateOffers orgId="org" record={record} interviews={[{id:'interview',positionId:'position',positionTitle:'Engineer',status:'done',scorecards:[]}]}/> : location.pathname==='/approval' ? <CandidateApproval orgId="org" record={{...record,currentAnnualCtc:480000}} nonce={0} onChanged={()=>{}}/> : <HiringManagerCandidates orgId="org"/>}</UiProvider>);`, resolveDir: process.cwd(), loader: 'tsx' },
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
            const workflow = { positions: [{ memberId: 'member', positionId: 'position', title: 'Engineer', stage: 'pending_approval', stageName: 'Pending Approval',
                raiser: 'Hiring Manager', packet: null, defaults: { profile: 'Engineer', proposedCtc: '600000' }, loi: null }],
                calculator: { earnings: ['Basic'], deductions: [], benefits: [] } };
            const approval = workflow.positions[0];
            await page.route('**/api/**', route => {
                const req = new URL(route.request().url());
                if (req.pathname.endsWith('/approval-workflow')) {
                    if (req.searchParams.get('view') === 'teams') return route.fulfill({ json: { hr: [], tech: [{ id: 'tech', name: 'Tech Reviewer' }] } });
                    if (req.searchParams.get('view') === 'letter') return route.fulfill({ json: { letter: 'Dear Candidate, here are your offer terms.', joiningDate: '2026-12-15' } });
                    if (route.request().method() === 'GET') return route.fulfill({ json: workflow });
                    saved = route.request().postDataJSON();
                    if (saved.action === 'request') approval.packet = { id: 'request', state: 'pending', reviewer: 'Tech Reviewer', details: saved.details };
                    if (saved.action === 'loi') approval.loi = { status: 'released' };
                    return route.fulfill({ json: { warnings: [], ...(saved.action === 'share' ? { url: 'https://app.test/salary-discussion/demo' } : {}) } });
                }
                if (req.searchParams.get('document') === 'offer-letter' && route.request().method() === 'POST') {
                    assert.match(route.request().postData(), /filename="Offer Letter.pdf"/);
                    approval.offerLetter.fileName = 'Offer Letter.pdf';
                    return route.fulfill({ json: { offer: { id: 'offer' } } });
                }
                if (req.searchParams.get('document') === 'offer-letter' && route.request().method() === 'PATCH') {
                    saved = route.request().postDataJSON();
                    approval.offerLetter.emailedAt = '2026-12-01T08:00:00Z';
                    approval.offerLetter.emailState = 'sent';
                    return route.fulfill({ json: { sentAt: approval.offerLetter.emailedAt } });
                }
                if (req.pathname.includes('/members/member') && route.request().method() === 'PATCH') {
                    saved = route.request().postDataJSON();
                    approval.stage = 'salary_completed'; approval.stageName = 'Salary Discussion Completed';
                    return route.fulfill({ json: { member: { stage: approval.stage } } });
                }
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
                    if (new URL(route.request().url()).pathname.endsWith('/candidates/interviews')) {
                        return route.fulfill({ json: { interview: { round: saved.round }, sent: [], screeningNoteMissing: true } });
                    }
                    return route.fulfill({ json: { ok: true, position: { id: 'position' }, screeningNoteMissing: saved.decision === 'select' } });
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
            assert.deepEqual([saved.title, saved.department, saved.location, saved.openings], [undefined, undefined, undefined, undefined]);
            assert.deepEqual([saved.filters.expMin, saved.filters.expMax, saved.prefer.locations], [0, 1, undefined]);
            await page.goto(`${base}/slots`);
            await page.getByRole('button', { name: 'Find available 60-minute slots' }).click();
            await page.getByRole('button', { name: /Tue.*1 Dec.*11:00/ }).click();
            assert.equal(await page.locator('input[type="datetime-local"]').inputValue(), '2026-12-01T11:00');
            assert.equal(await page.getByRole('combobox', { name: /^Round/ }).inputValue(), 'Manager');
            await page.getByRole('button', { name: 'Schedule interview', exact: true }).click();
            await page.getByText('Screening note missing', { exact: true }).waitFor();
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
            const select = page.getByRole('button', { name: 'Select and move to Pending Approval' });
            assert.equal(await select.isDisabled(), true);
            await page.getByLabel('Proposed annual CTC').fill('650000');
            await select.click();
            await page.getByRole('dialog').waitFor({ state: 'hidden' });
            assert.equal(saved.proposedCtc, 650000);
            await page.getByRole('status').getByText('Candidate moved forward. Screening note hasn’t been saved.', { exact: true }).waitFor();
            await page.goto(`${base}/offer`);
            await page.getByText(/HR can send the approval request/).waitFor();
            assert.equal(await page.getByRole('button', { name: 'Select and make an offer' }).count(), 0);
            await page.goto(`${base}/approval`);
            const summary = page.getByRole('region', { name: 'Approval, salary discussion and LOI' });
            await summary.getByText('Hiring Manager', { exact: true }).waitFor();
            assert.equal(await summary.getByRole('button', { name: 'Send LOI', exact: true }).count(), 0);
            await summary.getByRole('button', { name: 'Request approval', exact: true }).click();
            assert.equal(await summary.getByLabel('Previous CTC (₹ / year)', { exact: true }).inputValue(), '480000');
            await summary.getByLabel('Send approval to').selectOption('tech');
            await summary.getByRole('option', { name: 'Tech Reviewer', exact: true }).waitFor({ state: 'attached' });
            await summary.getByLabel('Test reviewer').selectOption('tech');
            await summary.getByRole('button', { name: 'Send approval request', exact: true }).click();
            await summary.getByText('Awaiting approval · Tech Reviewer', { exact: true }).waitFor();
            assert.equal(saved.reviewerId, 'tech');
            approval.packet.state = 'approved'; approval.packet.reviewReason = 'Budget confirmed';
            approval.stage = 'approval_granted'; approval.stageName = 'Approval Granted';
            await page.evaluate(() => window.dispatchEvent(new Event('focus')));
            await summary.getByText('Budget confirmed', { exact: true }).waitFor();
            await summary.getByRole('button', { name: 'Share meeting link and salary annexure' }).click();
            await summary.getByLabel('Meeting link').fill('https://meet.example.test/call');
            await summary.getByLabel('Basic (₹)').fill('50000');
            await summary.getByRole('button', { name: 'Create salary discussion link' }).click();
            await summary.getByRole('link', { name: 'Open the salary discussion link' }).waitFor();
            assert.equal(saved.breakup.Basic, 50000);
            approval.packet.salaryResponse = 'agreed'; approval.stage = 'salary_pending'; approval.stageName = 'Salary Discussion Pending';
            await page.evaluate(() => window.dispatchEvent(new Event('focus')));
            await summary.getByText('Agreed', { exact: true }).waitFor();
            assert.equal(await summary.getByRole('button', { name: 'Send LOI', exact: true }).count(), 0);
            await summary.getByRole('button', { name: 'Mark salary discussion completed' }).click();
            await summary.getByRole('button', { name: 'Send LOI', exact: true }).click();
            const letterForm = summary.getByRole('form', { name: 'Edit and send letter of intent' });
            await letterForm.getByRole('textbox', { name: /Letter of intent/i }).fill('Dear Candidate, these are the edited terms.');
            await summary.getByRole('checkbox', { name: 'Email', exact: true }).uncheck();
            await summary.getByRole('checkbox', { name: 'WhatsApp', exact: true }).check();
            await summary.getByRole('button', { name: 'Send LOI', exact: true }).click();
            await summary.getByText('Released: awaiting answer', { exact: true }).waitFor();
            assert.deepEqual(saved.channels, { email: false, whatsapp: true });
            assert.equal(await summary.getByRole('button', { name: 'Upload offer letter' }).count(), 0);
            approval.stage = 'offer'; approval.stageName = 'Offer Letter'; approval.loi = { status: 'accepted' };
            approval.offerLetter = { offerId: 'offer', fileName: null };
            await page.evaluate(() => window.dispatchEvent(new Event('focus')));
            const offerLetter = summary.getByRole('region', { name: 'Offer letter', exact: true });
            await offerLetter.getByLabel('Offer letter PDF (up to 4 MB)').setInputFiles({ name: 'Offer Letter.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.7') });
            await offerLetter.getByRole('button', { name: 'Upload offer letter' }).click();
            assert.equal(await offerLetter.getByRole('link', { name: 'Download Offer Letter.pdf' }).getAttribute('href'), '/api/candidates/offers/offer?orgId=org&document=offer-letter');
            await offerLetter.getByRole('button', { name: 'Send offer letter' }).click();
            await offerLetter.getByRole('textbox', { name: 'Subject' }).fill('Your Engineer offer');
            const emailBody = offerLetter.getByRole('textbox', { name: /Message/ });
            assert.match(await emailBody.inputValue(), /position attached/);
            await emailBody.fill('Hello, please review your attached offer letter.');
            await offerLetter.getByRole('button', { name: 'Send email', exact: true }).click();
            await offerLetter.getByRole('status').getByText(/Emailed/).waitFor();
            assert.equal(saved.subject, 'Your Engineer offer');
            assert.equal(saved.email, 'candidate@example.test');
            await page.close();
        }
    } finally {
        await browser?.close();
        await new Promise(done => server.close(done));
    }
});
