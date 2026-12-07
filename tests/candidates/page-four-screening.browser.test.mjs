import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import postcss from 'postcss';
import tailwind from '@tailwindcss/postcss';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { build } from 'esbuild';
import { chromium } from 'playwright';

test('screening review, editable questions and Tech report switches work on desktop and mobile', { timeout: 60000 }, async () => {
    const screenshots = process.env.SCREENING_SCREENSHOTS;
    if (screenshots) await mkdir(screenshots,{recursive:true});
    const fields = [
        {id:'city',label:'Current city',type:'text',required:true},
        {id:'notice',label:'Notice period (days)',type:'number',required:true},
        {id:'experience',label:'Experience relevant to this role',type:'text',required:true},
        {id:'skills',label:'Which reporting tools have you used?',type:'textarea',required:false},
    ];
    const styles = (await readFile('app/globals.css','utf8')).replace('@import "tailwindcss";',
        '@import "tailwindcss" source(none);\n@source "../frontend/components/candidates";\n@source "../frontend/components/admin/HrmsNotificationSettings.tsx";\n@source "../frontend/components/recruitment/workspace/hub-ui.ts";');
    const css = (await postcss([tailwind()]).process(styles,{from:resolve('app/globals.css')})).css;
    const bundle = await build({ stdin: { contents: `import React from 'react'; import {createRoot} from 'react-dom/client';
import HrmsNotificationSettings from './frontend/components/admin/HrmsNotificationSettings';
import ScreeningPanel from './frontend/components/candidates/ScreeningPanel';
import {UiProvider} from './frontend/components/candidates/ui';
createRoot(document.getElementById('root')).render(location.pathname==='/notifications' ? <HrmsNotificationSettings orgId="org"/> : <UiProvider value={{notify(){},reportError(){}}}><ScreeningPanel orgId="org" record={{id:'application',candidateId:'candidate'}} onSendApplication={id => { window.sentForPosition = id; }} /></UiProvider>);`,
        resolveDir: process.cwd(), loader: 'tsx' }, bundle: true, write: false, format: 'iife', tsconfig: resolve('tsconfig.json'), define: { 'process.env': '{}' } });
    const server = createServer((_request, response) => {
        response.setHeader('Content-Type', 'text/html');
        response.end(`<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><main data-recruitment-workspace class="mx-auto max-w-4xl p-4 sm:p-8"><div id="root"></div></main><script>${bundle.outputFiles[0].text.replace(/<\/script/gi, '<\\/script')}</script>`);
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
            const requests = [];
            await page.route('**/api/candidates/positions/**/screening-questions**', route => {
                requests.push(route.request().method());
                return route.fulfill({json:{own:route.request().postDataJSON().fields}});
            });
            await page.route('**/api/candidates/screening**', route => {
                if (route.request().method() === 'POST') {
                    saved = route.request().postDataJSON();
                    review = { ...saved, at: '2026-11-29T09:00:00Z', byName: 'Recruiter', memberId: 'member' };
                    return route.fulfill({ json: { result: { status: 'reviewed' } } });
                }
                return route.fulfill({ json: { questions: fields, views: [{ positionId: 'position', positionTitle: 'Operations Analyst', stage:'screening_pending', review,
                    jd:'Department: Operations\nLocation: Mumbai\nRole summary\nAnalyse daily occupancy and service performance across properties.',
                    editor:{fields, fallback:fields,standard:fields,own:[],max:25,hasJd:true},
                    screening: { id: 'screening', status: 'answered', answers: {city:'Mumbai',notice:15,experience:'3 years in operations',skills:'Excel, Power BI and SQL'}, sentAt:'2026-11-28T08:00:00Z',sentByName:'Recruitment team', answeredAt: '2026-11-29T08:00:00Z' } }] } });
            });
            await page.goto(`http://127.0.0.1:${server.address().port}`);
            const button = page.getByRole('button', { name: 'Mark screening complete', exact: true });
            await button.waitFor();
            assert.equal(await button.isDisabled(), false);
            await page.getByRole('button',{name:'Show the job description'}).click();
            if (screenshots) await page.screenshot({path:resolve(screenshots,width===1440?'screening.png':'mobile-screening.png'), fullPage:true});
            await page.getByRole('button',{name:'Edit screening questions'}).click();
            const question=page.getByLabel('Question 1',{exact:true});
            assert.equal(await question.inputValue(),'Current city');
            if (screenshots && width===1440) await page.screenshot({path:resolve(screenshots,'question-editor.png')});
            await question.fill('Which city do you currently live in?');
            await page.getByRole('button',{name:'Save',exact:true}).click();
            await page.getByRole('dialog').waitFor({state:'hidden'});
            assert.deepEqual(requests,['PUT']);
            await page.getByText('Awaiting recruiter review', { exact: true }).waitFor();
            assert.equal(await page.getByLabel(/annual CTC/).count(), 0);
            await page.getByRole('button', { name: 'Send job application', exact: true }).click();
            assert.equal(await page.evaluate(() => window.sentForPosition), 'position');
            assert.equal(saved, undefined);
            await page.getByLabel('Screening review note').fill('Reviewed answers and phone screening');
            await button.click();
            await page.getByText('Completed', { exact: true }).waitFor();
            assert.deepEqual(saved, { orgId: 'org', applicationId: 'application', positionId: 'position', action: 'complete_review', note: 'Reviewed answers and phone screening' });
            assert.equal(await page.getByLabel('Screening review note').inputValue(), saved.note);
            let config={settings:{},version:1};
            await page.route('**/api/recruitment/notification-settings**', route=>{
                if(route.request().method()==='PATCH') config={settings:route.request().postDataJSON().settings,version:2};
                return route.fulfill({json:config});
            });
            await page.goto('http://127.0.0.1:'+server.address().port+'/notifications');
            await page.getByLabel('Find notification event').fill('Completed interview report');
            const director=page.getByRole('switch',{name:'Completed interview report to directors Email',exact:true});
            const standard=page.getByRole('switch',{name:'Completed interview report to HR, direct manager and HOD Email',exact:true});
            await director.waitFor();
            assert.equal(await standard.getAttribute('aria-checked'),'true');
            assert.equal(await director.getAttribute('aria-checked'),'false');
            if(screenshots && width===1440) await page.screenshot({path:resolve(screenshots,'director-notifications.png')});
            await director.click();
            await page.getByRole('button',{name:'Discard',exact:true}).click();
            assert.equal(await director.getAttribute('aria-checked'),'false');
            await director.click();
            await page.getByRole('button',{name:'Save channels',exact:true}).click();
            await page.waitForFunction(()=>[...document.querySelectorAll('button')].some(b=>b.textContent.trim()==='Save channels' && b.disabled));
            assert.deepEqual(config.settings.director_interview_report.sort(),['app','whatsapp']);
            await page.close();
        }
    } finally {
        await browser?.close();
        await new Promise(done => server.close(done));
    }
});
