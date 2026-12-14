import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { test } from 'node:test';
import { build } from 'esbuild';
import { chromium } from 'playwright';

test('HR edits the generated attachment and chooses between both offer PDFs', async () => {
    const bundle = await build({ stdin:{contents:`import React from 'react';import {createRoot} from 'react-dom/client';
import CandidateApproval from './frontend/components/candidates/CandidateApproval';
import {UiProvider} from './frontend/components/candidates/ui';
createRoot(document.querySelector('main')).render(<UiProvider value={{notify(){},reportError(){}}}><CandidateApproval orgId="org" record={{candidateId:'candidate',fullName:'Test Candidate',email:'test@example.test'}} nonce={0} onChanged={()=>{}}/></UiProvider>);`,
        resolveDir:process.cwd(),loader:'tsx'},bundle:true,write:false,define:{'process.env':'{}'},tsconfig:'tsconfig.json' });
    const browser = await chromium.launch({headless:true,executablePath:['C:/Program Files/Google/Chrome/Application/chrome.exe','/usr/bin/chromium'].find(existsSync)});
    try {
        for (const width of [1440,390]) {
            const page = await browser.newPage({viewport:{width,height:900}});
            page.setDefaultTimeout(10000);
            const letter = {offerId:'offer', fileName:'Uploaded.pdf'};
            let sent;
            await page.route('https://app.test/**', route=>{
                const url = new URL(route.request().url());
                if(url.pathname==='/') return route.fulfill({contentType:'text/html',body:'<main></main>'});
                if(url.pathname.endsWith('/approval-workflow')) return route.fulfill({json:{positions:[{
                    memberId:'member',positionId:'position',title:'Engineer',stage:'offer',stageName:'Offer Letter',defaults:{},packet:null,loi:{status:'accepted'},offerLetter:letter
                }]}});
                if(url.pathname.endsWith('/generated-offer')){
                    if(route.request().method()==='PUT'){
                        assert.equal(route.request().postDataJSON().document.body,'Reviewed terms');
                        letter.generatedRevision='11111111-1111-4111-8111-111111111111';
                        return route.fulfill({json:{revision:letter.generatedRevision}});
                    }
                    return route.fulfill({json:{revision:null,document:{body:'Original terms'}}});
                }
                sent=route.request().postDataJSON();
                return route.fulfill({json:{sentAt:new Date().toISOString()}});
            });
            await page.goto('https://app.test/');
            await page.addScriptTag({content:bundle.outputFiles[0].text});
            await page.getByRole('button',{name:'Generate offer letter'}).click();
            await page.getByLabel('Letter text',{exact:true}).fill('Reviewed terms');
            await page.getByRole('button',{name:'Generate PDF'}).click();
            await page.getByRole('link',{name:'Preview generated offer letter PDF'}).waitFor();
            assert.ok(await page.getByRole('link',{name:'Download Uploaded.pdf'}).isVisible());
            const send=page.getByRole('button',{name:'Send offer letter'});
            assert.ok(await send.isDisabled());
            await page.getByLabel('PDF to email').selectOption('generated');
            await send.click();
            await Promise.all([
                page.waitForResponse(response=>response.url().includes('/offers/offer?') && response.request().method()==='PATCH'),
                page.getByRole('button',{name:'Send email',exact:true}).click(),
            ]);
            assert.equal(sent.source,'generated');
            assert.equal(sent.revision,letter.generatedRevision);
            await page.close();
        }
    } finally { await browser.close(); }
});
