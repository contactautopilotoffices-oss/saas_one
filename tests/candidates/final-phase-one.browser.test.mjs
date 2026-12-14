import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {createServer} from 'node:http';
import {resolve} from 'node:path';
import {test} from 'node:test';
import {build} from 'esbuild';
import {chromium} from 'playwright';

test('Search retries loading, sends to all matches, and audits selected exports',async()=>{
 const bundle=await build({stdin:{contents:`import React from 'react';import{createRoot}from'react-dom/client';import SearchView from './frontend/components/candidates/SearchView';import{UiProvider}from './frontend/components/candidates/ui';createRoot(document.getElementById('root')).render(<UiProvider value={{notify(message){document.getElementById('notice').textContent=message},reportError(){}}}><SearchView orgId="org" dataVersion={0} onDataChanged={()=>{}}/></UiProvider>);`,resolveDir:process.cwd(),loader:'tsx'},bundle:true,write:false,format:'iife',tsconfig:resolve('tsconfig.json'),define:{'process.env':'{}'}});
 const server=createServer((_req,res)=>{res.setHeader('Content-Type','text/html');res.end(`<div id="notice"></div><div id="root"></div><script>${bundle.outputFiles[0].text.replace(/<\/script/gi,'<\\/script')}</script>`);});await new Promise(done=>server.listen(0,'127.0.0.1',done));
 let browser;try{
 browser=await chromium.launch({headless:true,executablePath:['C:/Program Files/Google/Chrome/Application/chrome.exe','/usr/bin/chromium'].find(existsSync)});
 for(const width of [1440,390]){
  const page=await browser.newPage({viewport:{width,height:1000}});page.setDefaultTimeout(10000);
  let auditOk=false,downloads=0,searchReads=0,positionReads=0;const errors=[];
  page.on('pageerror',e=>errors.push(e.message));page.on('download',()=>downloads++);
  const record={id:'record',candidateId:'person',fullName:'Test',email:'test@example.test',phone:null,currentOrganization:null,currentDesignation:null,location:null,totalExpMonths:null,role:null,candidateSource:null,sourcingDate:null,relevantExpMonths:null,noticePeriodDays:null,currentInhand:null,expectedInhand:null,remark:null,status:'new',sheetId:null,sourceRow:null,createdAt:'2026-01-01',updatedAt:'2026-01-01'};
  await page.route('**/api/**',route=>{
   const url=new URL(route.request().url());
   if(url.pathname.endsWith('/rank')) return route.fulfill({json:{aiRanked:true,matchingCount:43,comparedCount:4,notices:[],
    results:[92,80,79,null].map((matchPercent,i)=>({rank:i+1,matchPercent,record:{...record,id:'row-'+i,fullName:'Applicant '+i},criteria:[],reasons:[],missing:[],summary:''}))}});
   if(url.pathname.endsWith('/audit')){assert.equal(route.request().postDataJSON().count,1);return route.fulfill({status:auditOk?200:503,json:auditOk?{ok:true}:{error:'Unavailable'}});}
   if(url.pathname.endsWith('/filter')) {
    searchReads++;
    if (searchReads === 1 && width === 390) return route.abort('internetdisconnected');
    if (searchReads === 1) return route.fulfill({status:503,json:{error:'Search temporarily unavailable'}});
    const {filters}=route.request().postDataJSON();
    const total=43-(filters.company ? 8 : 0)-(filters.locations.length ? 2 : 0);
    return route.fulfill({json:{records:[record],total,blankCount:0,page:1,pageSize:20,resumeFields:true}});
   }
   if(url.pathname.endsWith('/options') && url.searchParams.get('field')==='resumeSourcedRole')
    return route.fulfill({json:{options:[{text:'BMS Operator',kind:'Designation',count:43}]}});
   if(url.pathname.endsWith('/positions')) { positionReads++;return route.fulfill({json:{positions:[{id:'position-1',title:'Engineer',location:'Bengaluru'}]}}); }
   if(url.pathname.endsWith('/positions/position-1')) return route.fulfill({json:{position:{id:'position-1',title:'Engineer',filters:{company:'Acme',locations:['Bengaluru']}}}});
   if(url.pathname.endsWith('/outreach/settings')) return route.fulfill({json:{settings:{templates:[{id:'wa_job_opening',channel:'whatsapp'}]}}});
   if(url.pathname.endsWith('/outreach/campaigns')) return route.fulfill({json:route.request().method()==='GET'?{mailboxes:[]}:
    {campaign:{id:'campaign-1',status:'done',counts:{sent:43,queued:0,sending:0,failed:0,unknown:0,skipped:0}},done:true}});
   return route.fulfill({json:url.pathname.endsWith('/filter-fields')?{applied:true,counts:{}}:{searches:[],positions:[],options:[],sheets:[]}});
  });
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.getByText(width===390?'Could not reach the server. Please check the connection and try again.':'Search temporarily unavailable').waitFor();
  assert.equal(await page.getByText('Loading results…',{exact:true}).count(),0);
  await page.getByRole('button',{name:'Retry search'}).click();
  const all=page.getByRole('button',{name:'Message all 43 matches'});
  await all.waitFor();assert.equal(positionReads,0,'closed position picker makes no request');
  await page.getByText('Start from a role or a saved search').click();
  await page.getByLabel('Designation / role sourced for',{exact:true}).click();
  const filtered=page.waitForRequest(req=>new URL(req.url()).pathname.endsWith('/filter') && req.postDataJSON()?.filters?.resumeSourcedRole==='BMS Operator');
  await page.getByRole('button',{name:/BMS Operator/}).click();
  await filtered;
  await all.click();
  const dialog=page.getByRole('dialog',{name:'Send a message to 43 candidates'});
  await dialog.getByRole('combobox').selectOption('position-1');
  await dialog.getByRole('checkbox',{name:'WhatsApp',exact:true}).check();
  const sent=page.waitForRequest(req=>req.method()==='POST'&&new URL(req.url()).pathname.endsWith('/outreach/campaigns'));
  await dialog.getByRole('button',{name:'Send to 43 candidates'}).click();
  const payload=(await sent).postDataJSON();
  assert.equal(payload.search.total,43);assert.equal(payload.applicationIds,undefined);assert.match(payload.search.requestId,/^[\da-f-]{36}$/);
  await dialog.getByRole('button',{name:'Close',exact:true}).last().click();
  await page.getByRole('checkbox',{name:'Select all shown',exact:true}).check();
  await page.getByRole('button',{name:'Export to Excel',exact:true}).click();await page.getByText('Export stopped: the audit record could not be saved.').waitFor();assert.equal(downloads,0);
  auditOk=true;const downloaded=page.waitForEvent('download');await page.getByRole('button',{name:'Export to Excel',exact:true}).click();const file=await downloaded;assert.match(file.suggestedFilename(),/^candidate-search-.*\.csv$/);assert.equal(downloads,1);await page.getByRole('button',{name:'Rank with AI'}).click();
  const threshold=page.getByRole('combobox',{name:'Minimum match score'});
  await threshold.selectOption('100');
  assert.ok(await page.getByRole('button',{name:'Send job application to 0',exact:true}).isDisabled());
  await threshold.selectOption('80');
  assert.equal(await page.getByRole('button',{name:'Message all 43 matches'}).count(),0);
  await page.getByRole('button',{name:'Send job application to 2',exact:true}).click();
  const rankedDialog=page.getByRole('dialog',{name:'Send job application to 2 candidates'});
  await rankedDialog.getByRole('combobox').selectOption('position-1');
  await rankedDialog.getByRole('checkbox',{name:'WhatsApp',exact:true}).check();
  const sending=page.waitForRequest(req=>req.method()==='POST'&&new URL(req.url()).pathname.endsWith('/outreach/campaigns'));
  await rankedDialog.getByRole('button',{name:'Send to 2 candidates'}).click();
  const rankedPayload=(await sending).postDataJSON();
  assert.deepEqual(rankedPayload.applicationIds,['row-0','row-1']);
  assert.equal(rankedPayload.jobApplication,true);assert.equal(rankedPayload.search,undefined);
  assert.deepEqual(errors,[]);await page.close();
 }
 }finally{await browser?.close();await new Promise(done=>server.close(done));}
});
