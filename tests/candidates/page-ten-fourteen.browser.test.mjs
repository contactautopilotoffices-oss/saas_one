import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {createServer} from 'node:http';
import {resolve} from 'node:path';
import {test} from 'node:test';
import {build} from 'esbuild';
import {chromium} from 'playwright';
test('candidate form recovers unsaved data after refresh and clears it on save',async()=>{
 const bundle=await build({stdin:{contents:`import React from 'react';import{createRoot}from'react-dom/client';import RecordForm from './frontend/components/candidates/RecordForm';import{reviewPage}from './backend/lib/candidates/review-page';import{UiProvider}from './frontend/components/candidates/ui';if(location.search.includes('review'))document.write(reviewPage('Feedback','<form><label>Comments<input name=comments></label></form>'));else createRoot(document.getElementById('root')).render(<UiProvider value={{notify(){},reportError(){}}}><RecordForm orgId="org" record={null} open onClose={()=>{}} onSaved={()=>{document.getElementById('saved').textContent='Saved'}}/></UiProvider>);`,resolveDir:process.cwd(),loader:'tsx'},bundle:true,write:false,format:'iife',tsconfig:resolve('tsconfig.json'),define:{'process.env':'{}'}});
 const server=createServer((_req,res)=>res.end(`<div id="saved"></div><div id="root"></div><script>${bundle.outputFiles[0].text.replace(/<\/script/gi,'<\\/script')}</script>`));await new Promise(done=>server.listen(0,'127.0.0.1',done));let browser;
 try{browser=await chromium.launch({headless:true,executablePath:['C:/Program Files/Google/Chrome/Application/chrome.exe','/usr/bin/chromium'].find(existsSync)});const page=await browser.newPage();page.setDefaultTimeout(7000);
 await page.route('**/api/**',route=>route.fulfill({json:route.request().method()==='POST'?{record:{id:'record'}}:{settings:{sources:{portal:'Portal'}}}}));
 await page.goto(`http://127.0.0.1:${server.address().port}`);await page.getByLabel(/^Full name/).fill('Draft Candidate');await page.getByLabel('State',{exact:true}).fill('Goa');await page.reload();
 assert.equal(await page.getByLabel(/^Full name/).inputValue(),'Draft Candidate');assert.equal(await page.getByLabel('State',{exact:true}).inputValue(),'Goa');
 await page.getByRole('button',{name:'Add candidate',exact:true}).click();await page.getByText('Saved',{exact:true}).waitFor();await page.reload();assert.equal(await page.getByLabel(/^Full name/).inputValue(),'');
 await page.goto(`http://127.0.0.1:${server.address().port}?review`);await page.getByLabel('Comments').fill('Draft feedback');await page.reload();assert.equal(await page.getByLabel('Comments').inputValue(),'Draft feedback');
 }finally{await browser?.close();await new Promise(done=>server.close(done));}
});
