import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { build } from 'esbuild';
import { chromium } from 'playwright';

test('joining date, contact outcome and onboarding case controls work on desktop and phone', { timeout: 60000 }, async () => {
    const bundle = await build({ stdin: { contents: `import React from 'react'; import {createRoot} from 'react-dom/client';
import OffersView from './frontend/components/candidates/OffersView';
import {UiProvider} from './frontend/components/candidates/ui';
createRoot(document.getElementById('root')).render(<UiProvider value={{notify(){},reportError(){}}}><OffersView orgId="org"/></UiProvider>);`, resolveDir: process.cwd(), loader: 'tsx' }, bundle: true, write: false, format: 'iife', tsconfig: resolve('tsconfig.json'), define: { 'process.env': '{}' } });
    const server = createServer((_request,response) => {
        response.setHeader('Content-Type','text/html');
        response.end(`<div id="root"></div><script>${bundle.outputFiles[0].text.replace(/<\/script/gi,'<\\/script')}</script>`);
    });
    await new Promise(done => server.listen(0,'127.0.0.1',done));
    let browser;
    try {
        browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || ['C:/Program Files/Google/Chrome/Application/chrome.exe','/usr/bin/chromium'].find(existsSync) });
        for (const width of [1440,390]) {
            const page = await browser.newPage({ viewport: { width,height:1000 }, reducedMotion:'reduce' });
            page.setDefaultTimeout(5000);
            let saved;
            let caseOpen = false;let joiningSends=0;
            const offer = { id:'offer',candidateName:'Candidate',positionId:'position',positionTitle:'Engineer',status:'accepted',joiningDate:'2026-12-10',proposedCtc:600000,bandMin:null,bandMax:600000,variancePct:null,breakup:{},letterGaps:[],events:[],createdAt:'2026-11-29T09:00:00Z' };
            await page.route('**/api/candidates/offers**', route => {
                if (route.request().method() === 'PATCH') {
                    saved=route.request().postDataJSON();
                    if(saved.action==='joining_message'){if(!saved.preview)joiningSends++;return route.fulfill({json:saved.preview?{preview:'Please join on the confirmed date at the office.'}:{sent:true}});}
                    if(saved.action==='joining_date') { offer.joiningDate=saved.joiningDate; caseOpen=true; }
                    return route.fulfill({json:{offer,ok:true}});
                }
                if(route.request().url().includes('handovers=1')) return route.fulfill({json:{handovers:[{id:'handover',offerId:'offer',candidateName:'Candidate',joiningDate:offer.joiningDate,status:'pending',snapshot:{},onboardingCase:caseOpen?{id:'case-12345678',status:'open'}:null}]}});
                return route.fulfill({json:{offers:[offer],canManageOffers:true}});
            });
            await page.goto(`http://127.0.0.1:${server.address().port}`);
            await page.getByRole('button',{name:'Send joining message',exact:true}).click();
            await page.getByLabel('Message type').selectOption('joining_instructions');
            await page.getByLabel('Joining venue').fill('Mumbai office');await page.getByLabel('Recruiter contact').fill('hr@example.test');
            await page.getByRole('button',{name:'Review message',exact:true}).click();await page.getByText('Please join on the confirmed date at the office.',{exact:true}).waitFor();assert.equal(joiningSends,0);
            await page.getByRole('button',{name:'Send this message',exact:true}).click();await page.getByRole('button',{name:'Send joining message',exact:true}).waitFor();assert.equal(joiningSends,1);
            const take=page.getByRole('button',{name:'Taken by onboarding',exact:true});
            await take.waitFor();
            assert.equal(await take.isDisabled(),true,'future joining handovers cannot be claimed as open cases');
            await page.getByRole('button',{name:'Change joining date',exact:true}).click();
            await page.getByLabel('Joining date',{exact:true}).fill('2026-12-05');
            await page.getByLabel(/Reason for changing the joining date/).fill('Candidate confirmed');
            await page.getByRole('button',{name:'Save joining date',exact:true}).click();
            await page.getByText(/Onboarding case case-123/).waitFor();
            assert.equal(saved.joiningDate,'2026-12-05');
            assert.equal(saved.reason,'Candidate confirmed');
            assert.equal(await take.isDisabled(),false);
            await page.getByRole('button',{name:'Log a call',exact:true}).click();
            await page.getByRole('combobox',{name:/^Contact outcome/}).selectOption('no_response');
            await page.getByLabel(/Contact notes/).fill('Tried twice');
            await page.getByRole('button',{name:'Log the call',exact:true}).click();
            await page.getByRole('button',{name:'Log a call',exact:true}).waitFor();
            assert.equal(saved.outcome,'no_response');
            await page.close();
        }
    } finally {
        await browser?.close(); await new Promise(done => server.close(done));
    }
});
