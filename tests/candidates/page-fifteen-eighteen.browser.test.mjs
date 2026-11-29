import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {createServer} from 'node:http';
import {resolve} from 'node:path';
import {test} from 'node:test';
import {build} from 'esbuild';
import {chromium} from 'playwright';
test('dashboard exports require auditing and HR can map the supplied joining template',async()=>{
 const bundle=await build({stdin:{contents:`import React from 'react';import{createRoot}from'react-dom/client';import Dashboard from './frontend/components/candidates/RecruitmentDashboardView';import IntegrationFiles from './frontend/components/candidates/IntegrationFiles';import{UiProvider}from './frontend/components/candidates/ui';createRoot(document.getElementById('root')).render(<UiProvider value={{notify(text){document.getElementById('notice').textContent=text},reportError(){}}}>{location.search.includes('integrations')?<IntegrationFiles orgId="org"/>:<Dashboard orgId="org"/>}</UiProvider>);`,resolveDir:process.cwd(),loader:'tsx'},bundle:true,write:false,format:'iife',tsconfig:resolve('tsconfig.json'),define:{'process.env':'{}'}});
 const server=createServer((_q,r)=>r.end(`<div id="notice"></div><div id="root"></div><script>${bundle.outputFiles[0].text.replace(/<\/script/gi,'<\\/script')}</script>`));await new Promise(done=>server.listen(0,'127.0.0.1',done));let browser;
 try{browser=await chromium.launch({headless:true,executablePath:['C:/Program Files/Google/Chrome/Application/chrome.exe','/usr/bin/chromium'].find(existsSync)});const page=await browser.newPage({viewport:{width:390,height:1000}});page.setDefaultTimeout(7000);let allowed=false,downloads=0,saved;
 page.on('download',()=>downloads++);
 await page.route('**/api/**',route=>{const r=route.request(),url=r.url();if(url.includes('/audit'))return route.fulfill({status:allowed?200:503,json:allowed?{ok:true}:{error:'Unavailable'}});
 if(url.includes('/integrations')){if(r.method()==='PATCH'){saved=r.postDataJSON();return route.fulfill({json:{ok:true}});}if(r.method()==='POST')return route.fulfill({json:{headers:['Employee','Work email']}});return route.fulfill({json:{columns:[],health:[]}});}
 return route.fulfill({json:{roles:[],today:{interviews:[],scorecardsPending:[],waiting:[],offersAwaiting:[]},funnel:[],sources:[],database:{total:3,addedThisMonth:2,retentionReview:1}}});});
 await page.goto(`http://127.0.0.1:${server.address().port}`);await page.getByRole('button',{name:'Export Today to Excel',exact:true}).click();await page.getByText('Export stopped: the audit record could not be saved.',{exact:true}).waitFor();assert.equal(downloads,0);
 allowed=true;const download=page.waitForEvent('download');await page.getByRole('button',{name:'Export Today to Excel',exact:true}).click();await download;assert.equal(downloads,1);
 await page.getByRole('button',{name:'Database',exact:true}).click();await page.getByText('Added this month',{exact:true}).waitFor();
 await page.goto(`http://127.0.0.1:${server.address().port}?integrations`);await page.getByLabel('Qandle joining import template',{exact:true}).setInputFiles({name:'qandle.csv',mimeType:'text/csv',buffer:Buffer.from('Employee,Work email')});
 await page.getByLabel('Employee',{exact:true}).selectOption('fullName');await page.getByLabel('Work email',{exact:true}).selectOption('email');await page.getByRole('button',{name:'Save template mapping',exact:true}).click();await page.getByText('Template mapping saved',{exact:true}).waitFor();assert.deepEqual(saved.columns,[{header:'Employee',field:'fullName'},{header:'Work email',field:'email'}]);
 }finally{await browser?.close();await new Promise(done=>server.close(done));}
});
