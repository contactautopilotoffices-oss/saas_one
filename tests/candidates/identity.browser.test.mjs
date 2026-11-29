import assert from 'node:assert/strict';
import test from 'node:test';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {resolve} from 'node:path';
import {build} from 'esbuild';
import {chromium} from 'playwright';
import postcss from 'postcss';
import tailwind from '@tailwindcss/postcss';

test('candidate resume retries and explicit HR duplicate decisions work on desktop and mobile',{timeout:180000},async()=>{
  const bundle=await build({stdin:{contents:`import React,{useState} from 'react';import {createRoot} from 'react-dom/client';import RecordForm from './frontend/components/candidates/RecordForm';import IdentityReview from './frontend/components/candidates/IdentityReview';function App(){const [open,setOpen]=useState(true),[changed,setChanged]=useState(false);return <><RecordForm orgId="test-org" record={null} open={open} onClose={()=>setOpen(false)} onSaved={()=>setOpen(false)}/><IdentityReview orgId="test-org" onChanged={()=>setChanged(true)}/>{changed&&<p>Directory refreshed</p>}</>}createRoot(document.getElementById('root')).render(<App/>);`,loader:'tsx',resolveDir:process.cwd()},bundle:true,write:false,format:'iife',platform:'browser',tsconfig:resolve('tsconfig.json'),define:{'process.env.NODE_ENV':'"development"'}});
  const css=(await postcss([tailwind()]).process((await readFile('app/globals.css','utf8')).replace('@import "tailwindcss";', '@import "tailwindcss" source(none);\n@source "../frontend/components/candidates";'),{from:resolve('app/globals.css')})).css;
  const server=createServer((_req,res)=>{res.setHeader('content-type','text/html');res.end(`<style>${css}</style><div id="root"></div><script>${bundle.outputFiles[0].text.replace(/<\/script/gi,'<\\/script')}</script>`);});
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  let browser;
  try{
    browser=await chromium.launch({headless:true,executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE||['C:/Program Files/Google/Chrome/Application/chrome.exe','/usr/bin/chromium'].find(existsSync)});
    for(const width of [1440,390]){
      const page=await browser.newPage({viewport:{width,height:1000},reducedMotion:'reduce'});page.setDefaultTimeout(10000);
      const errors=[];page.on('pageerror',e=>errors.push(e.message));
      let creates=0,attachments=0,resolved=false,decision;
      await page.route('**/api/**',async route=>{
        const req=route.request(),path=new URL(req.url()).pathname;
        if(path==='/api/candidates'&&req.method()==='POST'){creates++;return route.fulfill({json:{record:{id:'record-one',candidateId:'person-one',fullName:'Asha Rao',email:'asha@example.test'}}});}
        if(path==='/api/candidates/record-one/resume'){
          attachments++;assert.match(req.headers()['content-type'],/multipart\/form-data/);assert.match(req.postDataBuffer().toString(),/resume\.pdf/);
          return route.fulfill(attachments===1?{status:502,json:{error:'Resume upload failed. Retry the attachment.'}}:{json:{fileId:'file-one'}});
        }
        if(path==='/api/candidates/identity'&&req.method()==='PATCH'){decision=req.postDataJSON();resolved=true;return route.fulfill({json:{candidateId:'person-one'}});}
        if(path==='/api/candidates/identity')return route.fulfill({json:{total:resolved?0:1,reviews:resolved?[]:[{id:'review-one',source:'existing',reason:'Existing profiles share contact details',payload:{contactKind:'phone',contact:'9876543210'},candidate_ids:['person-one','person-two'],candidates:[{id:'person-one',full_name:'Asha Rao',email:'asha@example.test',phone:'9876543210'},{id:'person-two',full_name:'Asha Rao',email:'other@example.test',phone:'9876543210'}]}]}});
        return route.fulfill({status:404,json:{error:'Unexpected test request'}});
      });
      await page.goto(`http://127.0.0.1:${server.address().port}`);
      await page.getByLabel('Full name *',{exact:true}).fill('Asha Rao');await page.getByLabel('Email',{exact:true}).fill('asha@example.test');
      await page.getByLabel('Attach resume',{exact:true}).setInputFiles({name:'unsafe.exe',mimeType:'application/octet-stream',buffer:Buffer.from('test')});
      await page.getByRole('alert').getByText('Choose a PDF or Word resume, up to 15 MB.').waitFor();
      await page.getByLabel('Attach resume',{exact:true}).setInputFiles({name:'resume.pdf',mimeType:'application/pdf',buffer:Buffer.from('%PDF-test')});
      await page.getByRole('button',{name:'Add candidate',exact:true}).click();
      await page.getByRole('alert').getByText(/Candidate saved/).waitFor();assert.equal(creates,1);assert.equal(attachments,1);
      assert.equal(await page.getByLabel('Full name *',{exact:true}).isDisabled(),true);
      await page.getByRole('button',{name:'Finish attachment',exact:true}).click();
      await page.getByRole('dialog',{name:'Add candidate',exact:true}).waitFor({state:'hidden'});assert.equal(creates,1);assert.equal(attachments,2);
      await page.getByRole('button',{name:'Duplicate review',exact:true}).click();
      await page.getByRole('button',{name:/Existing profiles share contact details/}).click();
      const merge=page.getByRole('button',{name:'Merge confirmed duplicate profiles',exact:true});assert.equal(await merge.isDisabled(),true);
      await page.getByRole('radio').first().check();assert.equal(await merge.isDisabled(),true);
      await page.getByRole('checkbox',{name:/I have compared all these profiles/}).check();await merge.click();
      await page.getByText('No unclear matches to review.',{exact:true}).waitFor();await page.getByText('Directory refreshed',{exact:true}).waitFor();
      assert.equal(decision.decision,'merge');assert.equal(decision.targetId,'person-one');assert.equal(decision.confirm,true);
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),`Fits ${width}px`);assert.deepEqual(errors,[]);
      await page.close();
    }
  }finally{await browser?.close();await new Promise(done=>server.close(done));}
});
