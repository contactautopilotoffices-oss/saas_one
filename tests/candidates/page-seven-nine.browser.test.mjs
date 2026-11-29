import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { build } from 'esbuild';
import { chromium } from 'playwright';

test('HR previews and approves mapped imports; export waits for its audit record',async()=>{
 const bundle=await build({stdin:{contents:`import React from 'react';import{createRoot}from'react-dom/client';import SheetsView from './frontend/components/candidates/SheetsView';import RecordsView from './frontend/components/candidates/RecordsView';import{UiProvider}from './frontend/components/candidates/ui';createRoot(document.getElementById('root')).render(<UiProvider value={{notify(message){document.getElementById('notice').textContent=message},reportError(){}}}>{location.search.includes('records')?<RecordsView orgId="org" dataVersion={0} onDataChanged={()=>{}}/>:<SheetsView orgId="org" dataVersion={0} onDataChanged={()=>{}}/>}</UiProvider>);`,resolveDir:process.cwd(),loader:'tsx'},bundle:true,write:false,format:'iife',tsconfig:resolve('tsconfig.json'),define:{'process.env':'{}'}});
 const server=createServer((_req,res)=>{res.setHeader('Content-Type','text/html');res.end(`<div id="notice"></div><div id="root"></div><script>${bundle.outputFiles[0].text.replace(/<\/script/gi,'<\\/script')}</script>`);});await new Promise(done=>server.listen(0,'127.0.0.1',done));
 let browser;try{
 browser=await chromium.launch({headless:true,executablePath:['C:/Program Files/Google/Chrome/Application/chrome.exe','/usr/bin/chromium'].find(existsSync)});
 for(const width of [1440,390]){
  const page=await browser.newPage({viewport:{width,height:1000},reducedMotion:'reduce'});page.setDefaultTimeout(7000);
  let posts=0,approved=false;const forms=[];
  await page.route('**/api/**',async route=>{
   const url=route.request().url();
   if(url.includes('/sheets') && route.request().method()==='POST'){
    posts++;const body=route.request().postData();forms.push(body);approved=body.includes('name="reviewId"');
    if(!approved)return route.fulfill({json:{preview:{reviewId:'review',columns:[{header:'Person',field:null}],headerRow:1,report:{imported:1,merged:0,rejected:0,flagged:0},warnings:[],rows:[{rowNumber:2,name:'Test',issues:[]}]}}});
    return route.fulfill({json:{sheet:{id:'sheet',name:'test.csv'},mode:'new',rowsRead:1,recordsAdded:1,recordsUpdated:0,rowsFlagged:0,rowsSkipped:0,newCandidates:1,matchedCandidates:0,candidatesWithResume:null}});
   }
   return route.fulfill({json:url.includes('sourcing-types')?{sources:{portal:'Portal'}}:url.includes('trackers')?{trackers:[]}: {sheets:[]}});
  });
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.getByRole('button',{name:'Import a sheet',exact:true}).click();
  await page.locator('input[type=file]').setInputFiles({name:'test.csv',mimeType:'text/csv',buffer:Buffer.from('Person\nTest')});
  const approve=page.getByRole('button',{name:'Approve import',exact:true});await approve.waitFor();assert.equal(approved,false);assert.equal(posts,1);
  await page.getByLabel('Person',{exact:true}).selectOption('fullName');assert.equal(await approve.isDisabled(),true);
  await Promise.all([page.waitForResponse(r=>r.url().includes('/sheets') && r.request().method()==='POST'),page.getByRole('button',{name:'Refresh preview',exact:true}).click()]);
  await approve.waitFor({state:'visible'});await approve.click();await page.getByRole('region',{name:'Import summary'}).waitFor();assert.equal(approved,true);assert.ok(forms[1].includes('fullName'));await page.close();
 }
 const page=await browser.newPage();page.setDefaultTimeout(7000);let auditOk=false,downloads=0;
 page.on('download',()=>downloads++);
 const record={id:'record',candidateId:'person',fullName:'Test',email:'test@example.test',phone:null,currentOrganization:null,currentDesignation:null,location:null,totalExpMonths:null,role:null,candidateSource:null,sourcingDate:null,relevantExpMonths:null,noticePeriodDays:null,currentInhand:null,expectedInhand:null,remark:null,status:'new',sheetId:null,sourceRow:null,createdAt:'2026-01-01',updatedAt:'2026-01-01'};
 await page.route('**/api/**',route=>route.fulfill({status:route.request().url().includes('/audit')&&!auditOk?503:200,json:route.request().url().includes('/audit')?(auditOk?{ok:true}:{error:'Unavailable'}):route.request().url().includes('/sheets')?{sheets:[]}:{records:[record],total:1,page:1,pageSize:25}}));
 await page.goto(`http://127.0.0.1:${server.address().port}?records`);
 await page.getByRole('checkbox',{name:'Select Test',exact:true}).first().check();await page.getByRole('button',{name:'Export to Excel',exact:true}).click();await page.getByText('Export stopped: the audit record could not be saved.').waitFor();assert.equal(downloads,0);
 auditOk=true;const download=page.waitForEvent('download');await page.getByRole('button',{name:'Export to Excel',exact:true}).click();await download;assert.equal(downloads,1);await page.close();
 }finally{await browser?.close();await new Promise(done=>server.close(done));}
});
