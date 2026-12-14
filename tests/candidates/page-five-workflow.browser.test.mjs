import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import postcss from 'postcss';
import tailwind from '@tailwindcss/postcss';

for (const controlsOnly of [true, false]) test(controlsOnly ? 'direct hiring, approval recipients, writing fields and dialog buttons on desktop and phone' : 'selection, approval, salary discussion and LOI controls work on desktop and phone', { timeout: 120000 }, async () => {
    const bundle = await build({ stdin: { contents: `import React from 'react'; import {createRoot} from 'react-dom/client';
import PositionForm from './frontend/components/candidates/PositionForm';
import {ScheduleInterviewForm} from './frontend/components/candidates/InterviewScheduler';
import HiringManagerCandidates from './frontend/components/recruitment/HiringManagerCandidates';
import {CandidateOffers} from './frontend/components/candidates/OffersView';
import CandidateApproval from './frontend/components/candidates/CandidateApproval';
import OutreachView from './frontend/components/candidates/OutreachView';
import {ClearActivityButton} from './frontend/components/candidates/PrivacyControls';
import ApprovalFormSettings from './frontend/components/candidates/ApprovalFormSettings';
import ApplyPage from './app/apply/[token]/page';
import {DEFAULT_STAGES} from './backend/lib/candidates/stage-list';
import {UiProvider} from './frontend/components/candidates/ui';
const position={id:'position',title:'Engineer',department:'Operations',location:'Mumbai',status:'open',interviewRounds:['Manager','HR'],filters:{expMin:0,expMax:1},prefer:{},openings:1,approvedRequest:{openings:1,hasExperience:true}};
const record={id:'application',candidateId:'candidate',fullName:'Candidate',email:'candidate@example.test',phone:'9876500123'};
const application = Promise.resolve({ token: 'demo' });
createRoot(document.getElementById('root')).render(<UiProvider value={{notify(){},reportError(){}}}>{location.pathname==='/templates' ? <OutreachView orgId="org"/> : location.pathname==='/direct' ? <PositionForm open orgId="org" onClose={()=>{}} onSaved={()=>{}}/> : location.pathname==='/clear' ? <ClearActivityButton record={record} orgId="org" onCleared={()=>{}}/> : location.pathname==='/position' ? <PositionForm open orgId="org" position={position} onClose={()=>{}} onSaved={()=>{}}/> : location.pathname==='/slots' ? <ScheduleInterviewForm orgId="org" position={position} record={record} member={{stage:'l1_pending'}} stages={DEFAULT_STAGES} onCancel={()=>{}} onSaved={()=>{}}/> : location.pathname==='/offer' ? <CandidateOffers orgId="org" record={record} interviews={[{id:'interview',positionId:'position',positionTitle:'Engineer',status:'done',scorecards:[]}]}/> : location.pathname==='/approval' ? <CandidateApproval orgId="org" record={{...record,currentAnnualCtc:480000,currentInhand:22000}} nonce={0} onChanged={()=>{}}/> : location.pathname==='/approval-settings' ? <ApprovalFormSettings orgId="org"/> : location.pathname==='/application' ? <ApplyPage params={application}/> : <HiringManagerCandidates orgId="org"/>}</UiProvider>);`, resolveDir: process.cwd(), loader: 'tsx' },
        bundle: true, write: false, format: 'iife', tsconfig: resolve('tsconfig.json'), define: { 'process.env': '{}' },
        plugins: [{ name: 'skip-recording-ui', setup(builder) {
            builder.onResolve({ filter: /^(next\/dynamic|.*\/(VideoCall|MeetingRecorder|MeetingReview|CallInsightsView))$/ }, args => ({ path: args.path, namespace: 'stub' }));
            builder.onLoad({ filter: /.*/, namespace: 'stub' }, ({ path }) => ({ contents: path === 'next/dynamic' ? 'export default ()=>()=>null' : 'export default ()=>null; export const CandidateOffers=()=>null;' }));
        } }],
    });
    const globals = await readFile('app/globals.css', 'utf8');
    const popupCss = (await postcss([tailwind()]).process(globals.replace('@import "tailwindcss";',
        '@import "tailwindcss" source(none);\n@source "../frontend/components/candidates/CandidateApproval.tsx";\n@source "../frontend/components/candidates/SalaryCalculator.tsx";\n@source "../frontend/components/candidates/ui.tsx";'),
    { from: resolve('app/globals.css') })).css;
    const manrope = await readFile('public/fonts/manrope/Manrope-Variable.ttf');
    const server = createServer((request, response) => {
        if (request.url === '/fonts/manrope/Manrope-Variable.ttf') {
            response.setHeader('Content-Type', 'font/ttf');
            return response.end(manrope);
        }
        const approval = ['/approval','/direct','/clear','/templates'].includes(request.url);
        response.setHeader('Content-Type', 'text/html');
        response.end(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">${approval ? `<style>${popupCss}</style>` : ''}<div id="root"${approval ? ' data-recruitment-workspace' : ''}></div><script>${bundle.outputFiles[0].text.replace(/<\/script/gi, '<\\/script')}</script>`);
    });
    await new Promise(done => server.listen(0, '127.0.0.1', done));
    let browser;
    try {
        browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || ['C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium'].find(existsSync) });
        for (const width of [1440, 390]) {
            const page = await browser.newPage({ viewport: { width, height: 1000 }, reducedMotion: 'reduce' });
            page.setDefaultTimeout(12000);
            let saved, previewed;
            const reactivated = new Set();
            let applicationAnswers;
            let fields = [{ key: 'candidateName', label: 'Candidate Name', visible: true, required: true }, { key: 'reason', label: 'Reason', visible: true, required: false }];
            const workflow = { company: 'Example Company', offerEmail: { subject: 'Offer letter for {{role}}', body: 'Dear {{candidate_name}}, your offer letter is attached.' }, positions: [{ memberId: 'member', positionId: 'position', title: 'Engineer', stage: 'pending_approval', stageName: 'Pending Approval',
                hod: 'Priya Shah', packet: null, defaults: { department: 'Operations', profile: 'Engineer', location: 'Mumbai', proposedCtc: '600000' }, loi: null }] };
            const approval = workflow.positions[0];
            await page.route('**/api/**', route => {
                const req = new URL(route.request().url());
                if (req.pathname.endsWith('/outreach/campaigns')) return route.fulfill({ json: {campaigns:[]} });
                if (req.pathname.endsWith('/outreach/settings')) {
                    if (route.request().method() === 'PATCH') {
                        saved = route.request().postDataJSON();
                        return route.fulfill({json: {settings:saved.settings}});
                    }
                    return route.fulfill({json: {placeholders:{role:'Position title'}, targets:{}, settings:{assignment:{library:[]}, deadlines:{}, templates:[
                        {id:'email_loi',name:'Letter of intent',channel:'email',subject:'Offer for {{role}}',body:'Dear candidate'},
                        {id:'email_candidate_approval',name:'Candidate approval request',channel:'email',subject:'Approval request',body:'Please review this candidate.'},
                    ]}}});
                }
                if (req.pathname === '/api/users/approve') {
                    const input = route.request().postDataJSON();
                    assert.deepEqual(input, {userId:input.userId,organizationId:'org',action:'approve',organizationAccessOnly:true,expectedRole:'finance'});
                    reactivated.add(input.userId);
                    return route.fulfill({json:{success:true}});
                }
                if (req.pathname === '/api/candidates/application/actions') return route.fulfill({ json: {positions:[{id:'position',title:'Engineer',location:'Mumbai'}]} });
                if (req.pathname === '/api/public/apply/demo') {
                    if (route.request().method() === 'POST') {
                        applicationAnswers = JSON.parse(/name="answers"\r\n\r\n([^\r]+)\r\n/.exec(route.request().postData())[1]);
                        return route.fulfill({ json: { thanks: 'Application received.', editResponse: { revision: 'revision', answers: applicationAnswers } } });
                    }
                    return route.fulfill({ json: { kind: 'application', companyName: 'WorkSquare', form: { title: 'Job application', intro: 'Apply here.',
                        consentText: 'I agree to submit my application.', fields: [
                            { id: 'sites', label: 'Sites', type: 'checkbox', required: true, options: ['Mumbai, West', 'Pune'] },
                            { id: 'shift', label: 'Shift', type: 'radio', required: true, options: ['Day', 'Night'] },
                            { id: 'department', label: 'Department', type: 'select', required: true, options: ['Operations', 'Tech'] },
                        ] } } });
                }
                if (req.pathname.endsWith('/approval-form')) {
                    if (route.request().method() === 'PUT') fields = route.request().postDataJSON().fields;
                    return route.fulfill({ json: { fields } });
                }
                if (req.pathname.endsWith('/approval-workflow')) {
                    if (req.searchParams.get('view') === 'letter') return route.fulfill({ json: { letter: 'Dear Candidate, your start date is {{joining_date}}.', joiningDate: '2026-12-15',
                        approvalId: 'request', draftId: approval.packet.salaryDraft.id, annexure: { earnings: [['Basic pay', 11632]], deductions: [['Employee PF', 1892]],
                            benefits: [['Employer PF', 22704]], bonuses: [['Performance bonus', 30000], ['Joining bonus (one-time)', 10000]],
                            gross: 30000, net: 27908, netLabel: 'In-hand salary', benefitsTotal: 200000, annualCtc: 600000 } } });
                    if (route.request().method() === 'GET') return route.fulfill({ json: workflow });
                    if (route.request().postDataJSON().action === 'preview') {
                        previewed = route.request().postDataJSON();
                        return route.fulfill({ json: { reviewer: { name: 'Priya Shah', email: 'priya@example.com' }, whatsapp: null, pageHtml: `<p>${previewed.details.hodNote ?? ''}</p>`,
                            email: { subject: 'Approve candidate', html: '<p>Approval email</p>', editable: { subject: 'Approve candidate', body: 'Hello Priya,\n\n{{event_details}}' } } } });
                    }
                    saved = route.request().postDataJSON();
                    if (saved.action === 'request') approval.packet = { ...approval.packet, id: 'request', state: 'pending', reviewer: approval.hod, details: saved.details };
                    if (saved.action === 'draft') approval.packet ??= { id: 'request', state: 'draft', reviewer: null, details: { location: 'Mumbai' } };
                    if (saved.action === 'draft') approval.packet.salaryDraft = { ...saved.compensation, id: 'draft', savedAt: '2026-12-01T08:00:00Z',
                        lines: { 'Basic pay': 11632, 'Personal allowance': 18368, 'Employee PF': 1892, 'Professional tax': 200, 'Employer PF': 29496 } };
                    if (saved.action === 'share') Object.assign(approval.packet, { meetingAt: new Date(saved.meetingAt + ':00+05:30').toISOString(), meetingUrl: 'https://app.test/guest/meeting' });
                    if (saved.action === 'loi' && approval.loi?.status !== 'approved') {
                        approval.loi = {status:'pending'};
                        return route.fulfill({json:{awaitingApproval:true,warnings:[]}});
                    }
                    if (saved.action === 'loi') approval.loi = {status:'released'};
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
                        return route.fulfill({ json: { interview: { round: saved.round }, sent: [] } });
                    }
                    return route.fulfill({ json: { ok: true, position: { id: 'position' } } });
                }
                const people = [{id:'manager', name:'Hiring Manager'}, {id:'finance',name:'Finance Lead'},
                    {id:'directory-only',name:'Nirupam Lahiri',guest:true,hasOrgRole:false},
                    ...['Pat','Sam'].map(id => ({id,name:id,...(reactivated.has(id) ? {} : {inactiveRole:'finance'})}))];
                if (req.searchParams.get('invitePreview') === '1') return route.fulfill({json:{people,
                    settings:{company:'Operations',online:'Use earphones',inPerson:'Visit reception',emailEnabled:true,whatsappEnabled:true,
                    email:{body:'{{round}} for {{full_name}} at {{interview_time}}. {{interview_page}}',subject:'Interview for {{role}}'},
                    whatsapp:{body:'See {{role}} at {{interview_time}}',campaign:'invite',params:['role','interview_time']}}}});
                if (route.request().url().includes('slots=1')) return route.fulfill({ json: { slots: ['2026-12-01T11:00'] } });
                if (route.request().url().includes('/candidates/offers')) return route.fulfill({ json: { offers: [], canManageOffers: true } });
                if (route.request().url().includes('hiring-manager')) return route.fulfill({ json: { positions: [{ id: 'position', title: 'Engineer', status: 'open', candidates: [{ memberId: 'member', name: 'Candidate', stage: 'on_hold', stageName: 'On hold', reviewStage: 'final_select', canDecide: true, interviews: [] }] }] } });
                return route.fulfill({ json: { people } });
            });
            const base = `http://127.0.0.1:${server.address().port}`;
            if (controlsOnly) {
                await page.goto(`${base}/direct`);
                const direct = page.getByRole('dialog', {name:'New position'});
                await direct.locator('#pos-title').fill('Facilities coordinator');
                const posted = page.waitForRequest(req => req.method() === 'POST' && new URL(req.url()).pathname === '/api/candidates/positions');
                await direct.getByRole('button', {name:'Save position'}).click();
                const positionInput = (await posted).postDataJSON();
                assert.equal(positionInput.title, 'Facilities coordinator');
                assert.equal(positionInput.requisitionId, undefined);
                await page.goto(`${base}/clear`);
                await page.getByRole('button', {name:'Clear activity…'}).click();
                const clear = page.getByRole('dialog');
                await clear.getByRole('button', {name:'Clear activity and remove from positions'}).waitFor();
                const bounds = await clear.boundingBox();
                for (const name of ['Cancel','Clear activity and remove from positions']) {
                    const button = await clear.getByRole('button', {name,exact:true}).boundingBox();
                    assert.ok(button.x >= bounds.x && button.x + button.width <= bounds.x + bounds.width + 1);
                }
                await clear.getByRole('button', {name:'Cancel'}).click();
                await page.goto(`${base}/slots`);
                const search = page.getByLabel('Search the interviewers');
                await search.focus();
                await page.getByRole('button', {name:/Nirupam Lahiri · Guest scorecard link/}).waitFor();
                await search.fill('Unknown employee');
                await page.getByText('No matching employees found in the Employee Directory.',{exact:true}).waitFor();
                await search.fill('Lahiri');
                await page.getByRole('button', {name:/Nirupam Lahiri/}).click();
                await page.getByRole('button', {name:'Remove Nirupam Lahiri'}).click();
                await page.getByLabel('Search the interviewers').fill('Pat');
                const interviewer = page.getByRole('button', {name:/Pat · Inactive/});
                page.once('dialog', dialog => dialog.dismiss());
                await interviewer.click();
                assert.equal(reactivated.size, 0);
                page.once('dialog', dialog => dialog.accept());
                await interviewer.click();
                await page.getByRole('button', {name:'Remove Pat'}).waitFor();
                assert.ok(reactivated.has('Pat'));
                await page.goto(`${base}/approval`);
                const summary = page.getByRole('region', { name: 'Approval & Offer', exact: true });
                approval.hod = null;
                await page.evaluate(() => window.dispatchEvent(new Event('focus')));
                await summary.getByText(/Assign an active department HOD/).waitFor();
                await summary.getByRole('button', {name:'Request approval', exact:true}).click();
                const unassigned = page.getByRole('dialog', {name:'Candidate approval details'});
                assert.ok(await unassigned.getByRole('button', {name:'Send approval request'}).isDisabled());
                await unassigned.getByRole('button', {name:'Cancel', exact:true}).click();
                approval.hod = 'Priya Shah';
                await page.evaluate(() => window.dispatchEvent(new Event('focus')));
                await summary.getByText('Priya Shah', {exact:true}).waitFor();
                await summary.getByRole('button', { name:'Request approval',exact:true }).click();
                const request = page.getByRole('dialog', { name:'Candidate approval details' });
                const reason = request.getByRole('textbox', {name:'Reason',exact:true});
                const initialHeight = await reason.evaluate(el => el.clientHeight);
                assert.ok(initialHeight >= 80);
                await reason.fill(Array(10).fill('A complete line of hiring context.').join('\n'));
                assert.ok(await reason.evaluate(el => el.clientHeight) > initialHeight);
                const recipient = request.getByRole('group', {name: 'Approval recipient'});
                assert.equal(await recipient.locator('strong').textContent(), 'Priya Shah');
                assert.equal(await recipient.getByRole('combobox').count(), 0);
                await request.getByRole('button', {name:'Send approval request',exact:true}).click();
                await summary.getByText('Awaiting approval', {exact:true}).waitFor();
                assert.equal(saved.reviewerId, undefined);
                assert.equal(saved.target, undefined);
                Object.assign(approval.packet, {state:'approved',meetingAt:'2026-12-15T06:00:00Z',meetingUrl:'https://app.test/guest/meeting'});
                await page.evaluate(() => window.dispatchEvent(new Event('focus')));
                const join = summary.getByRole('link', {name:'Join salary discussion'});
                assert.equal(await join.getAttribute('href'), 'https://app.test/guest/meeting');
                assert.ok((await join.boundingBox()).height >= 32);
                await page.goto(`${base}/templates`);
                await page.getByRole('button', {name:'Templates',exact:true}).click();
                await page.getByLabel('Template to edit').selectOption('email_candidate_approval');
                await page.getByLabel('Subject', {exact:true}).fill('Approval requested for {{role}}');
                await page.getByLabel('Button label', {exact:true}).fill('Review application');
                await page.getByText('Preview with sample details', {exact:true}).click();
                await page.getByText('Approval requested for Facilities Manager', {exact:true}).waitFor();
                const patch = page.waitForRequest(req => req.method() === 'PATCH' && req.url().includes('/outreach/settings'));
                await page.getByRole('button', {name:/^Save/}).click();
                assert.equal((await patch).postDataJSON().settings.templates[1].buttonLabel,'Review application');
                await page.close();
                continue;
            }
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
            // Owner 2026-12-09: the 60-minute slot finder is removed; HR picks any time.
            assert.equal(await page.getByRole('button', { name: /available 60-minute slots/ }).count(), 0);
            await page.locator('input[type="datetime-local"]').fill('2026-12-01T11:00');
            assert.equal(await page.locator('input[type="datetime-local"]').inputValue(), '2026-12-01T11:00');
            const round = page.getByRole('combobox', { name: /^Round/ });
            assert.equal(await round.inputValue(), 'L1');
            assert.deepEqual(await round.locator('option').allTextContents(), ['L1', 'L2', 'L3', 'Director', 'Final', 'Manager', 'HR', 'Salary discussion']);
            await round.selectOption('Manager');
            const invite = page.getByRole('region',{name:'Candidate invitation preview'});
            await invite.getByText('Interview for Engineer', {exact:true}).waitFor();
            await invite.getByText(/See Engineer at Tue, 1 Dec/).waitFor();
            await page.getByLabel('Search the interviewers').fill('Hiring');
            await page.getByRole('button',{name:/Hiring Manager/}).click();
            await page.getByLabel('The interviewers on WhatsApp').uncheck();
            await page.getByLabel('Candidate on WhatsApp').uncheck();
            await page.reload();
            await page.getByRole('button',{name:'Remove Hiring Manager'}).waitFor();
            assert.equal(await page.getByLabel('The interviewers on WhatsApp').isChecked(),false);
            assert.equal(await page.getByLabel('Candidate on WhatsApp').isChecked(),false);
            await invite.getByText('Interview for Engineer', {exact:true}).waitFor();
            assert.equal(await invite.getByText('WhatsApp',{exact:true}).count(),0);
            await page.getByRole('button', { name: 'Schedule interview', exact: true }).click();
            await page.getByText(/Interview scheduled: Manager/).waitFor();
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
            await page.goto(`${base}/offer`);
            await page.getByText(/HR can send the approval request/).waitFor();
            assert.equal(await page.getByRole('button', { name: 'Select and make an offer' }).count(), 0);
            await page.goto(`${base}/approval`);
            const summary = page.getByRole('region', { name: 'Approval & Offer', exact: true });
            await summary.getByText('Priya Shah', { exact: true }).waitFor();
            // Owner 2026-12-08 order: salary discussion → LOI → HOD approval → Offer Letter.
            approval.stage = 'salary_pending'; approval.stageName = 'Salary Discussion Pending';
            await page.evaluate(() => window.dispatchEvent(new Event('focus')));
            await summary.getByText('Salary Discussion Pending', { exact: true }).waitFor();
            assert.equal(await summary.getByRole('button', { name: 'Request approval', exact: true }).count(), 0);
            assert.equal(await summary.getByRole('button', { name: 'Mark salary discussion completed' }).count(), 0, 'save the salary calculation first');
            await summary.getByRole('button', { name: 'Open CTC calculator' }).click();
            const calculator = page.getByRole('dialog', { name: 'Salary Discussion · CTC calculator' });
            assert.equal(await calculator.getByLabel('Target amount (₹)', { exact: true }).inputValue(), '600000');
            await calculator.getByLabel('Performance bonus (₹/year)', { exact: true }).fill('30000');
            await calculator.getByLabel('Joining bonus (one-time) (₹)', { exact: true }).fill('10000');
            assert.equal(await calculator.getByLabel('State', { exact: true }).inputValue(), 'Maharashtra');
            await calculator.getByLabel('Calculation mode').selectOption('gross');
            await calculator.getByLabel('Target amount (₹)', { exact: true }).fill('30000');
            await calculator.getByLabel('Wage skill category').selectOption('Skilled');
            await calculator.getByLabel('Gender', { exact: true }).selectOption('Male');
            await calculator.getByLabel('ESIC covered?', { exact: true }).selectOption('Yes');
            await calculator.getByLabel('Payroll month (1–12)').selectOption('11');
            await calculator.getByRole('row', { name: /SALARY IN-HAND \(A-B\).*27,908/ }).waitFor();
            assert.equal(await calculator.getByText(/approved amount/).count(), 0, 'nothing is approved yet, so nothing to match');
            const summaryBox = calculator.getByRole('complementary', { name: 'CTC summary' });
            assert.equal(await summaryBox.getByText('₹4,29,496', { exact: true }).count(), 1);
            await calculator.getByRole('row', { name: /Performance bonus.*30,000/ }).waitFor();
            await calculator.getByRole('row', { name: /Joining bonus \(one-time\).*10,000/ }).waitFor();
            if (width === 1440) {
                const content = calculator.locator('form > fieldset');
                await page.setViewportSize({ width: 1366, height: 768 });
                const scroll = await content.evaluate(element => element.scrollHeight - element.clientHeight);
                assert.ok(scroll <= 150, `laptop calculator needs ${scroll}px of scrolling`);
                if (process.env.CTC_CALCULATOR_SCREENSHOT) {
                    await page.setViewportSize({ width, height: 900 });
                    await content.evaluate(element => { element.scrollTop = 0; document.activeElement?.blur(); });
                    await calculator.screenshot({ path: process.env.CTC_CALCULATOR_SCREENSHOT, animations: 'disabled' });
                }
                await page.setViewportSize({ width, height: 1000 });
            }
            const calculationNotes = calculator.getByText('Calculation notes and wage checks', { exact: true });
            await calculationNotes.click();
            await calculator.getByText('10% Basic if gross ≥ ₹50,000 and residual permits', { exact: false }).waitFor();
            await calculationNotes.click();
            const deductions = calculator.getByRole('table', { name: 'Employee deductions' });
            const other = calculator.getByLabel('Other deductions / month', { exact: true });
            const otherRow = deductions.getByLabel('LWF / other fixed deduction / month', { exact: true });
            assert.equal(await other.inputValue(), '');
            assert.equal(await other.getAttribute('placeholder'), '0');
            await other.pressSequentially('500');
            assert.equal(await otherRow.inputValue(), '500');
            await other.fill('0');
            await other.press('End');
            await other.press('Backspace');
            assert.equal(await other.inputValue(), '');
            await otherRow.fill('0500');
            assert.equal(await otherRow.inputValue(), '500');
            assert.equal(await other.inputValue(), '500');

            const pt = calculator.getByLabel('PT override / month', { exact: true });
            const ptSetting = calculator.getByLabel('PT setting', { exact: true });
            const ptRow = deductions.getByLabel('Professional Tax / month', { exact: true });
            assert.equal(await pt.inputValue(), '');
            assert.equal(await pt.getAttribute('placeholder'), '0');
            await pt.pressSequentially('0');
            assert.equal(await ptSetting.inputValue(), 'Override');
            assert.equal(await ptRow.inputValue(), '0');
            await pt.press('Backspace');
            assert.equal(await ptSetting.inputValue(), 'Auto');
            assert.equal(await ptRow.getAttribute('placeholder'), '200');
            await ptRow.fill('125');
            assert.equal(await pt.inputValue(), '125');

            const pf = deductions.getByLabel('Provident Fund / month', { exact: true });
            const esi = deductions.getByLabel('ESIC / month', { exact: true });
            await pf.fill('1700');
            await pf.fill('');
            assert.equal(await pf.getAttribute('placeholder'), '1892');
            await pf.fill('1700');
            await esi.fill('50');
            await deductions.getByRole('row', { name: /Professional Tax.*1,500/ }).waitFor();
            await deductions.getByRole('row', { name: /SALARY IN-HAND \(A-B\).*27,625/ }).waitFor();
            await summaryBox.getByText('₹27,625', { exact: true }).waitFor();
            await calculator.getByRole('button', { name: 'Save salary draft' }).click();
            await summary.getByRole('button', { name: 'Edit salary draft' }).click();
            assert.equal(await calculator.getByLabel('Target amount (₹)', { exact: true }).inputValue(), '30000');
            assert.equal(saved.compensation.inputs.esi, 'auto');
            assert.deepEqual([await pf.inputValue(), await esi.inputValue(), await pt.inputValue(), await other.inputValue()], ['1700', '50', '125', '500']);
            await calculator.getByRole('button', { name: 'Cancel' }).click();
            assert.equal(await summary.getByRole('button', { name: 'Preview LOI and annexure', exact: true }).count(), 0);
            await summary.getByRole('button', { name: 'Mark salary discussion completed' }).click();
            await summary.getByRole('button', { name: 'Preview LOI and annexure', exact: true }).click();
            const letterForm = page.getByRole('dialog', { name: 'LOI and salary annexure' });
            const preview = letterForm.getByRole('region', { name: 'LOI and annexure preview' });
            await preview.getByText('Dear Candidate, your start date is 2026-12-15.', { exact: true }).waitFor();
            await letterForm.getByRole('textbox', { name: /Letter of intent/i }).fill('Dear Candidate, these are the edited terms.');
            await preview.getByText('Dear Candidate, these are the edited terms.', { exact: true }).waitFor();
            await letterForm.getByRole('checkbox', { name: 'Email', exact: true }).uncheck();
            await letterForm.getByRole('checkbox', { name: 'WhatsApp', exact: true }).check();
            await letterForm.getByRole('button', { name: 'Send LOI or request approval', exact: true }).click();
            await summary.getByText('Waiting for offer approval.', {exact:false}).waitFor();
            assert.equal(saved.allowDirect, true);
            approval.loi = {status:'approved'};
            await page.evaluate(() => window.dispatchEvent(new Event('focus')));
            await summary.getByRole('button', { name: 'Preview LOI and annexure', exact: true }).click();
            await letterForm.getByRole('checkbox', { name: 'Email', exact: true }).uncheck();
            await letterForm.getByRole('checkbox', { name: 'WhatsApp', exact: true }).check();
            await letterForm.getByRole('button', { name: 'Send LOI and annexure', exact: true }).click();
            await summary.getByText('Released: awaiting answer', { exact: true }).waitFor();
            assert.deepEqual(saved.channels, { email: false, whatsapp: true });
            assert.equal(await summary.getByRole('button', { name: 'Upload offer letter' }).count(), 0);
            // Accepting the LOI moves the candidate to Pending Approval; the approval form starts from the LOI salary.
            approval.stage = 'pending_approval'; approval.stageName = 'Pending Approval'; approval.loi = { status: 'accepted' };
            Object.assign(approval.defaults, { joiningCtcMonthly: '50000', joiningGrossMonthly: '30000', proposedSalary: '27908', joiningDate: '2026-12-15' });
            await page.evaluate(() => window.dispatchEvent(new Event('focus')));
            await summary.getByText('Pending Approval', { exact: true }).waitFor();
            assert.equal(await summary.getByRole('button', { name: 'Open CTC calculator' }).count(), 0);
            await summary.getByRole('button', { name: 'Request approval', exact: true }).click();
            const requestPopup = page.getByRole('dialog', { name: 'Candidate approval details' });
            assert.equal(await requestPopup.getByLabel('Joining CTC Monthly', { exact: true }).inputValue(), '50000');
            assert.equal(await requestPopup.getByLabel('Last Net Monthly', { exact: true }).inputValue(), '22000');
            assert.equal(await requestPopup.getByLabel('Calculation mode').count(), 0);
            await requestPopup.getByLabel('Joining Gross Monthly', { exact: true }).fill('30000');
            await requestPopup.getByLabel('Joining Net Monthly', { exact: true }).fill('27908');
            assert.equal(await requestPopup.getByLabel('Percentage Hike', { exact: true }).inputValue(), '27%');
            const frame = await requestPopup.boundingBox();
            const footer = await requestPopup.getByRole('button', { name: 'Send approval request', exact: true }).boundingBox();
            assert.ok(frame.width < width && footer.y + footer.height < 1000, 'the popup fits the viewport and keeps Submit visible');
            const recipient = requestPopup.getByRole('group', {name: 'Approval recipient'});
            assert.equal(await recipient.locator('strong').textContent(), 'Priya Shah');
            assert.equal(await recipient.getByRole('combobox').count(), 0);
            await requestPopup.getByRole('button', {name:'Cancel', exact:true}).click();
            await summary.getByRole('button', {name:'Request approval', exact:true}).click();
            assert.equal(await requestPopup.getByLabel('Joining Gross Monthly', {exact:true}).inputValue(), '30000', 'filled from the accepted LOI');
            await requestPopup.getByLabel('Performance bonus (₹/year)', { exact: true }).fill('30000');
            await requestPopup.getByLabel('Joining bonus (one-time) (₹)', { exact: true }).fill('10000');
            // Owner 2026-12-09: HR previews the HOD email and approval page, edits them, and sends from the preview.
            await requestPopup.getByRole('button', { name: 'Preview', exact: true }).click();
            const subject = requestPopup.getByLabel('Subject', { exact: true });
            await subject.waitFor();
            assert.equal(await subject.inputValue(), 'Approve candidate');
            await subject.fill('Please approve Candidate Name');
            await requestPopup.getByLabel('Note to HOD', { exact: false }).fill('Please approve by Friday');
            await requestPopup.locator('iframe[title="HOD approval page preview"]').waitFor();
            await requestPopup.getByRole('button', { name: 'Send approval request', exact: true }).click();
            await summary.getByText('Awaiting approval', { exact: true }).waitFor();
            assert.equal(previewed.details.performanceBonus, '30000', 'the preview is built from the form details');
            assert.equal(saved.emailText.subject, 'Please approve Candidate Name');
            assert.equal(saved.details.hodNote, 'Please approve by Friday');
            assert.equal(saved.target, undefined);
            assert.equal(saved.reviewerId, undefined);
            assert.equal(saved.details.proposedCtc, '600000');
            assert.equal(saved.compensation, undefined);
            approval.packet.state = 'changes'; approval.packet.reviewReason = 'Confirm joining location';
            await page.evaluate(() => window.dispatchEvent(new Event('focus')));
            const changes = summary.getByRole('region', { name: 'Approval changes requested', exact: true });
            await changes.getByText('Confirm joining location', { exact: true }).waitFor();
            await changes.getByRole('button', { name: 'Revise and resend approval' }).click();
            await requestPopup.getByText('Confirm joining location', { exact: true }).waitFor();
            assert.equal(await requestPopup.getByLabel('Joining CTC Monthly', { exact: true }).inputValue(), '50000');
            await requestPopup.getByRole('button', { name: 'Cancel', exact: true }).click();
            approval.packet.state = 'approved'; approval.packet.reviewReason = 'Budget confirmed';
            await page.evaluate(() => window.dispatchEvent(new Event('focus')));
            await summary.getByText('Budget confirmed', { exact: true }).waitFor();
            approval.stage = 'approval_granted'; approval.stageName = 'Approval Granted'; approval.loi = null;
            Object.assign(approval.packet.details, { proposedCtc: '389496', joiningGrossMonthly: '30000', proposedSalary: '27908' });
            await page.evaluate(() => window.dispatchEvent(new Event('focus')));
            await summary.getByRole('button', { name: 'Preview and send LOI', exact: true }).click();
            await preview.getByText('Dear Candidate, your start date is 2026-12-15.', { exact: true }).waitFor();
            await letterForm.getByRole('button', { name: 'Cancel', exact: true }).click();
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
            assert.equal(await emailBody.inputValue(), 'Dear Candidate, your offer letter is attached.');
            await emailBody.fill('Hello, please review your attached offer letter.');
            await offerLetter.getByRole('button', { name: 'Send email', exact: true }).click();
            await offerLetter.getByRole('status').getByText(/Emailed/).waitFor();
            assert.equal(saved.subject, 'Your Engineer offer');
            assert.equal(saved.email, 'candidate@example.test');
            await page.goto(`${base}/approval-settings`);
            await page.getByLabel('Label for Reason', { exact: true }).fill('Hiring reason');
            await page.getByLabel('Require Reason', { exact: true }).check();
            await page.getByLabel('Show Candidate Name', { exact: true }).uncheck();
            await page.getByRole('button', { name: 'Move Reason up' }).click();
            await page.getByRole('button', { name: 'Save form' }).click();
            await page.getByRole('button', { name: 'Save form' }).locator('xpath=self::*[@disabled]').waitFor();
            assert.deepEqual(fields, [{ key: 'reason', label: 'Hiring reason', visible: true, required: true },
                { key: 'candidateName', label: 'Candidate Name', visible: false, required: true }]);
            if (width === 1440) {
                await page.goto(`${base}/application`);
                await page.getByRole('checkbox', { name: 'Mumbai, West' }).check();
                await page.getByRole('checkbox', { name: 'Pune' }).check();
                await page.getByRole('radio', { name: 'Day' }).check();
                await page.getByRole('combobox').selectOption('Operations');
                await page.getByRole('checkbox', { name: 'I agree to submit my application.' }).check();
                await page.getByRole('button', { name: 'Submit application', exact: true }).click();
                await page.getByRole('button', { name: 'Do you want to edit your response?' }).click();
                assert.deepEqual(applicationAnswers, { sites: ['Mumbai, West', 'Pune'], shift: 'Day', department: 'Operations' });
                assert.equal(await page.getByRole('checkbox', { name: 'Mumbai, West' }).isChecked(), true);
                assert.equal(await page.getByRole('checkbox', { name: 'Pune' }).isChecked(), true);
            }
            Object.assign(approval, { stage: 'pending_approval', stageName: 'Pending Approval', packet: null, loi: null, offerLetter: null });
            approval.routing = { choose: true, options: [{ id: 'hod', name: 'Meera', role: 'Department HOD' }, { id: 'director', name: 'Rushabh Shah', role: 'Director' }] };
            await page.goto(`${base}/approval`);
            await summary.getByRole('button', { name: 'Request approval', exact: true }).click();
            const routed = page.getByRole('dialog', { name: 'Candidate approval details' });
            assert.equal(await routed.getByLabel('Send approval to').inputValue(), '');
            assert.equal(await routed.getByRole('button', { name: 'Send approval request' }).isEnabled(), false);
            const role = width === 1440 ? 'Director · Rushabh Shah' : 'Department HOD · Meera';
            await routed.getByLabel('Send approval to').selectOption({ label: role });
            await routed.getByRole('button', { name: 'Send approval request' }).click();
            await routed.waitFor({ state: 'detached' });
            assert.equal(saved.target, 'route');
            assert.equal(saved.reviewerId, width === 1440 ? 'director' : 'hod');
            await page.close();
        }
    } finally {
        await browser?.close();
        await new Promise(done => server.close(done));
    }
});
