import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {createServer} from 'node:http';
import {resolve} from 'node:path';
import {test} from 'node:test';
import {build} from 'esbuild';
import {chromium} from 'playwright';

test('Search exports selected results only after the export audit succeeds',async()=>{
 const bundle=await build({stdin:{contents:`import React from 'react';import{createRoot}from'react-dom/client';import SearchView from './frontend/components/candidates/SearchView';import{UiProvider}from './frontend/components/candidates/ui';createRoot(document.getElementById('root')).render(<UiProvider value={{notify(message){document.getElementById('notice').textContent=message},reportError(){}}}><SearchView orgId="org" dataVersion={0} onDataChanged={()=>{}}/></UiProvider>);`,resolveDir:process.cwd(),loader:'tsx'},bundle:true,write:false,format:'iife',tsconfig:resolve('tsconfig.json'),define:{'process.env':'{}'}});
 const server=createServer((_req,res)=>{res.setHeader('Content-Type','text/html');res.end(`<div id="notice"></div><div id="root"></div><script>${bundle.outputFiles[0].text.replace(/<\/script/gi,'<\\/script')}</script>`);});await new Promise(done=>server.listen(0,'127.0.0.1',done));
 let browser;try{
 browser=await chromium.launch({headless:true,executablePath:['C:/Program Files/Google/Chrome/Application/chrome.exe','/usr/bin/chromium'].find(existsSync)});
 for(const width of [1440,390]){
  const page=await browser.newPage({viewport:{width,height:1000}});page.setDefaultTimeout(7000);let auditOk=false,downloads=0;const errors=[];
  page.on('pageerror',e=>errors.push(e.message));page.on('download',()=>downloads++);
  const record={id:'record',candidateId:'person',fullName:'Test',email:'test@example.test',phone:null,currentOrganization:null,currentDesignation:null,location:null,totalExpMonths:null,role:null,candidateSource:null,sourcingDate:null,relevantExpMonths:null,noticePeriodDays:null,currentInhand:null,expectedInhand:null,remark:null,status:'new',sheetId:null,sourceRow:null,createdAt:'2026-01-01',updatedAt:'2026-01-01'};
  await page.route('**/api/**',route=>{
   const url=route.request().url();if(url.includes('/audit')){assert.equal(route.request().postDataJSON().count,1);return route.fulfill({status:auditOk?200:503,json:auditOk?{ok:true}:{error:'Unavailable'}});}
   return route.fulfill({json:url.includes('/filter-fields')?{applied:true,counts:{}}:url.includes('/filter')?{records:[record],total:1,blankCount:0,page:1,pageSize:25,resumeFields:true}:{searches:[],positions:[],options:[],sheets:[]}});
  });
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.getByRole('checkbox',{name:'Select all shown',exact:true}).check();
  await page.getByRole('button',{name:'Export to Excel',exact:true}).click();await page.getByText('Export stopped: the audit record could not be saved.').waitFor();assert.equal(downloads,0);
  auditOk=true;const downloaded=page.waitForEvent('download');await page.getByRole('button',{name:'Export to Excel',exact:true}).click();const file=await downloaded;assert.match(file.suggestedFilename(),/^candidate-search-.*\.csv$/);assert.equal(downloads,1);assert.deepEqual(errors,[]);await page.close();
 }
 }finally{await browser?.close();await new Promise(done=>server.close(done));}
});
