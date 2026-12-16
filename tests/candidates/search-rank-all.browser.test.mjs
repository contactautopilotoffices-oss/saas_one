// Owner 2026-12-15: "Rank with AI" ranks everyone in groups. Owner 2026-12-16: groups of 15, and the list is in pages of
// 50 (Previous / page numbers / Next) instead of loading more on scroll; the ranked list is paged the same way.
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {createServer} from 'node:http';
import {resolve} from 'node:path';
import {test} from 'node:test';
import {build} from 'esbuild';
import {chromium} from 'playwright';

test('Search shows pages of 50 and ranks every candidate in groups',async()=>{
 const bundle=await build({stdin:{contents:`import React from 'react';import{createRoot}from'react-dom/client';import SearchView from './frontend/components/candidates/SearchView';import{UiProvider}from './frontend/components/candidates/ui';createRoot(document.getElementById('root')).render(<UiProvider value={{notify(){},reportError(){}}}><SearchView orgId="org" dataVersion={0} onDataChanged={()=>{}}/></UiProvider>);`,resolveDir:process.cwd(),loader:'tsx'},bundle:true,write:false,format:'iife',tsconfig:resolve('tsconfig.json'),define:{'process.env':'{}'}});
 const server=createServer((_req,res)=>{res.setHeader('Content-Type','text/html');res.end(`<div id="root"></div><script>${bundle.outputFiles[0].text.replace(/<\/script/gi,'<\\/script')}</script>`);});
 await new Promise(done=>server.listen(0,'127.0.0.1',done));
 const TOTAL=130;
 const person=n=>({id:'row-'+n,candidateId:'person-'+n,fullName:'Applicant '+n,email:null,phone:'98765'+String(n).padStart(5,'0'),currentOrganization:null,currentDesignation:null,location:null,totalExpMonths:null,role:null,candidateSource:null,sourcingDate:null,relevantExpMonths:null,noticePeriodDays:null,currentInhand:null,expectedInhand:null,remark:null,status:'new',sheetId:null,sourceRow:null,createdAt:'2026-01-01',updatedAt:'2026-01-01'});
 const score=n=>(n*37)%101;
 let browser;
 try{
  browser=await chromium.launch({headless:true,executablePath:['C:/Program Files/Google/Chrome/Application/chrome.exe','/usr/bin/chromium'].find(existsSync)});
  const page=await browser.newPage({viewport:{width:1440,height:900}});page.setDefaultTimeout(15000);
  const errors=[],pages=[],groups=[];let open=0,most=0,failedOnce=false;
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/api/**',async route=>{
   const url=new URL(route.request().url());
   if(url.pathname.endsWith('/filter')){
    const {page:p,pageSize,countOnly}=route.request().postDataJSON();
    if(countOnly) return route.fulfill({json:{total:TOTAL}});
    pages.push(p);const from=(p-1)*pageSize;
    return route.fulfill({json:{records:Array.from({length:Math.max(0,Math.min(pageSize,TOTAL-from))},(_,i)=>person(from+i)),total:TOTAL,blankCount:0,page:p,pageSize,resumeFields:true}});
   }
   if(url.pathname.endsWith('/rank')){
    const {group}=route.request().postDataJSON();groups.push(group);
    open++;most=Math.max(most,open);await new Promise(r=>setTimeout(r,150));open--;
    if(group===2&&!failedOnce){failedOnce=true;return route.fulfill({json:{aiRanked:false,results:[],matchingCount:TOTAL,comparedCount:0,topN:15,notices:[],searchId:null,understood:{summary:'',chips:[]}}});}
    const ids=Array.from({length:Math.max(0,Math.min(15,TOTAL-(group-1)*15))},(_,i)=>(group-1)*15+i);
    const results=ids.map(n=>({rank:1,record:person(n),matchPercent:score(n),criteria:[],reasons:[],missing:[],summary:''})).sort((a,b)=>b.matchPercent-a.matchPercent);
    return route.fulfill({json:{aiRanked:true,results,matchingCount:TOTAL,comparedCount:ids.length,topN:15,notices:[],searchId:null,understood:{summary:'',chips:[]}}});
   }
   return route.fulfill({json:url.pathname.endsWith('/filter-fields')?{applied:true,counts:{}}:{searches:[],positions:[],options:[],sheets:[]}});
  });
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  const cards=page.locator('ol > li');
  await page.getByText('Applicant 49',{exact:true}).waitFor();
  assert.equal(await cards.count(),50,'the first page is 50');
  await page.getByText('Showing 1–50 of 130').waitFor();
  await page.mouse.wheel(0,100000);await page.waitForTimeout(300);
  assert.deepEqual(pages,[1],'scrolling loads nothing more');
  await page.getByRole('button',{name:'Next'}).click();
  await page.getByText('Applicant 99',{exact:true}).waitFor();
  assert.equal(await page.getByText('Applicant 0',{exact:true}).count(),0,'a new page replaces the list');
  await page.getByText('Showing 51–100 of 130').waitFor();
  await page.getByRole('button',{name:'Page 3'}).click();
  await page.getByText('Applicant 129',{exact:true}).waitFor();
  assert.equal(await cards.count(),30);
  assert.equal(await page.getByRole('button',{name:'Next'}).isDisabled(),true);
  assert.deepEqual(pages,[1,2,3],'each page loaded once');
  assert.equal(await page.getByRole('button',{name:/^Show more/}).count(),0);

  await page.getByRole('button',{name:'Rank with AI'}).click();
  // Owner 2026-12-17: no "Rank against which job?" pop-up; with no JD loaded it ranks against the filters.
  assert.equal(await page.getByText('Rank against which job?').count(),0);
  await page.getByRole('button',{name:'Ranked',exact:true}).waitFor();
  const want=Array.from({length:Math.ceil(TOTAL/15)},(_,i)=>i+1);
  assert.deepEqual([...groups].sort((a,b)=>a-b),[...want.slice(0,2),2,...want.slice(2)],'every group asked for, the one the AI missed once more');
  assert.ok(most<=4,`${most} at once`);
  await page.getByText(`Ranked all ${TOTAL} by AI`).waitFor();
  await page.getByText(`Showing 1–50 of ${TOTAL}`).waitFor();
  const best=[...Array(TOTAL).keys()].sort((a,b)=>score(b)-score(a)||a-b);
  assert.equal(await cards.count(),50,'the ranked list starts on page 1, 50 to a page');
  assert.match(await cards.first().innerText(),new RegExp(`Applicant ${best[0]}\\b`),'best match first');
  await page.getByRole('button',{name:'Page 2'}).click();
  await page.getByText(`Showing 51–100 of ${TOTAL}`).waitFor();
  assert.match(await cards.first().innerText(),new RegExp(`Applicant ${best[50]}\\b`),'page 2 goes on from page 1');
  await page.getByRole('button',{name:'Page 3'}).click();
  await page.getByText('Applicant '+best[TOTAL-1],{exact:true}).waitFor();
  assert.equal(await cards.count(),30);
  assert.deepEqual(pages,[1,2,3],'paging the ranked list asks the server for nothing');
  assert.equal(await page.getByRole('button',{name:'Stop'}).count(),0);
  assert.deepEqual(errors,[]);
 }finally{await browser?.close();await new Promise(done=>server.close(done));}
});
