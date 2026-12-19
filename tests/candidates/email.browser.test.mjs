import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import postcss from 'postcss';
import tailwind from '@tailwindcss/postcss';

async function withMailbox(checkMailbox) {
  const bundle = await build({ stdin: { contents: `import React from 'react'; import {createRoot} from 'react-dom/client'; import EmailView from './frontend/components/candidates/EmailView'; createRoot(document.getElementById('root')).render(<EmailView orgId="test-org" onSettings={()=>{}} onRequisitions={()=>{}}/>);`, loader: 'tsx', resolveDir: process.cwd() },
    bundle: true, write: false, format: 'iife', platform: 'browser', tsconfig: resolve('tsconfig.json'), define: { 'process.env.NODE_ENV': '"development"' } });
  const css = (await postcss([tailwind()]).process((await readFile('app/globals.css', 'utf8')).replace('@import "tailwindcss";', '@import "tailwindcss" source(none);\n@source "../frontend/components/candidates";'), { from: resolve('app/globals.css') })).css;
  const server = createServer((_req, res) => { res.setHeader('content-type', 'text/html; charset=utf-8'); res.end(`<style>${css}</style><div id="root" style="padding:16px"></div><script>${bundle.outputFiles[0].text.replace(/<\/script/gi, '<\\/script')}</script>`); });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || ['C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium'].find(existsSync);
  let browser;
  try {
    browser = await chromium.launch({ executablePath, headless: true });
    for (const width of [1440, 390]) {
      const page = await browser.newPage({ viewport: { width, height: 1000 } });
      const errors = []; page.on('pageerror', e => errors.push(e.message));
      await page.addInitScript(() => {
        window.requests = [];
        const box = { id: 'box', address: 'hr@example.com', connected: true, active: true, can_send: true, folder_id: '123', folder_name: 'Recruitment', email_scan_start: 1 };
        const candidate = { id: 'record', candidateId: 'candidate', fullName: 'Asha', email: 'asha@example.com', phone: '9876543210' };
        const cvFiles = ['Asha.pdf','Invoice.pdf'].map((file_name,n)=>({id:'file'+n,file_name,file_size:1234,status:'pending',sender:'hr@example.test',subject:'NVite',received_at:'2026-05-29T06:00:00Z'}));
        let draft = null; let synced = true; let requestCreated = false; let profiles=[];
        const work={id:'work',version:1,state:'open',starred:false,unread:true,priority:'important',ai_status:'done',ai_summary:'A hiring request needs HR review.',ai_reason:'The email requests supervisors.',ai_evidence:'Please recruit two supervisors.',owner_id:'user',owner_name:'HR User'};
        const incoming = { work, message_id:'777', html:'<table><tr><td><a style="background:teal" href="https://example.test/scorecard">Open scorecard</a><script>window.untrusted=true</script><img src="https://example.test/pixel" onerror="alert(1)"></td></tr></table>', has_attachments: true, id: 'incoming', connection_id: 'box', direction: 'incoming', status: 'received', sender: 'manager@example.com', recipient: 'hr@example.com', subject: 'Need two supervisors', body: 'Please recruit two supervisors.\n<script>window.untrusted=true</script>', body_loaded: true, received_at: '2026-11-22T06:00:00Z' };
        window.fetch = async (input, init = {}) => {
          const url = new URL(String(input), location.origin); const body = init.body ? JSON.parse(init.body) : null;
          window.requests.push({ path: url.pathname, body });
          let data;
          if (body) {
            if (body.action === 'draft') {
              draft = { id: body.id, created_by: 'user', html: body.html, connection_id: 'box', candidate_id: body.candidateId ?? null, reply_to_id: body.replyToId ?? null, direction: 'outgoing', status: 'draft', sender: box.address, recipient: body.replyToId ? incoming.sender : candidate.email, subject: body.subject, body: body.body, received_at: '2026-11-22T06:00:00Z', updated_at: '2026-11-22T06:00:00.000Z' }; data = { message: draft };
            } else if (body.action === 'send') { draft.status = 'sent'; data = { message: draft }; }
            else if (body.action === 'find-cvs') {
              if(body.search) for(let i=0;i<50;i++) cvFiles.push({...cvFiles[0],id:'extra'+i,file_name:'Candidate '+i+'.pdf',status:'pending'});
              data={id:'scan'};
            }
            else if (body.action === 'review-cvs') {
              for(const f of cvFiles) if(body.ids.includes(f.id)) f.status=body.decision==='import'?'queued':body.decision==='reject'?'skipped':'pending';
              data={changed:body.ids.length};
            }
            else if (body.action === 'sync') { synced = true; data = { complete: true, added: 1 }; }
            else if (body.action === 'write-email') {
              if (body.instruction === 'Stop this') await new Promise(done => setTimeout(done, 600));
              data = { subject: 'Availability', body: body.body ? 'Shorter draft' : 'Please confirm your availability.' };
            }
            else if(body.action==='reply-draft')data={body:'Hello,\n\nThank you for sharing the hiring requirements. We will review them.\n\nKind regards,\nHR team'};
            else if(body.action==='extract-profile'){profiles=[{id:'profile',version:1,state:'review',fields:{fullName:'Asha',email:'asha@example.com',candidateSource:'Email'},evidence:'Application'}];data={count:1};}
            else if(body.action==='publish-profile'){profiles[0].state='published';data={record:candidate};}
            else if(body.action==='work'){Object.assign(work,body,{version:work.version+1});data={ok:true};}
            else if (body.action === 'requisition') { requestCreated = true; data = { requisition: { id: 'req', status: 'draft' } }; }
          } else if (url.pathname === '/api/candidates/resume-mail') data = url.searchParams.get('view')==='folders'?{folders:[{folderId:'123',folderName:'Inbox'}]}:url.searchParams.get('view')==='items'?{items:[],total:0}:{connections:[box]};
          else if (url.pathname === '/api/candidates') data = { records: [candidate] };
          else if (url.pathname === '/api/candidates/outreach/settings') data = { settings: { templates: [] } };
          else if(url.searchParams.get('view')==='cv-review'){
            const items=cvFiles.filter(f=>f.status===url.searchParams.get('status'));
            const start=50*(Number(url.searchParams.get('page')||1)-1);
            data={items:items.slice(start,start+50),ids:items.map(i=>i.id),counts:Object.fromEntries(['pending','queued','skipped'].map(st=>[st,cvFiles.filter(f=>f.status===st).length])),
              jobs:[{id:'scan',kind:'find',state:'done',created_at:'2026-12-18T12:00:00Z',checked:1,ignored:0,failed:0}]};
          }
          else if(url.searchParams.get('view')==='ready-cvs') data={items:[],total:0,pending:0};
          else if (url.searchParams.get('view') === 'attachments') data = { attachments: [{ id: 'file', name: 'resume.pdf', size: 1024 }] };
          else if (url.searchParams.get('view') === 'people') data = { people: [] };
          else if (url.searchParams.get('view') === 'draft-files') data = { files: [] };
          else if (url.searchParams.get('view') === 'draft') data = { html: draft.html, cc: [], bcc: [] };
          else if (url.searchParams.get('view') === 'message' && draft && url.searchParams.get('id') === draft.id) data = { message:draft, thread:[draft], work:null, profiles:[] };
          else if (url.searchParams.get('view') === 'message') data = { message: incoming, thread: [incoming],work,profiles, requisitionId: requestCreated ? 'req' : null };
          else if (url.searchParams.get('view') === 'messages') data = { messages: [...(synced && !url.searchParams.get('candidateId') ? [incoming] : []), ...(draft ? [draft] : [])], total: synced ? 1 : 0 };
          else data = { connections: [box], canRaise: true,userId:'user' };
          return Response.json(data ?? {});
        };
      });
      await page.goto(`http://127.0.0.1:${server.address().port}`);
      await checkMailbox(page, width);
      assert.deepEqual(errors, []);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no page-wide horizontal overflow');
      await page.close();
    }
  } finally { await browser?.close(); await new Promise(done => server.close(done)); }
}

test('mailbox navigation, thread selection and attachments on desktop and phone', { timeout: 120000 }, async () => {
  await withMailbox(async (page, width) => {
    page.setDefaultTimeout(6000);
    const button = name => page.getByRole('button', { name, exact: true });
    await button('Check for new email').click();
    const list = page.getByRole('list', { name: 'Emails', exact: true });
    await list.getByRole('checkbox').check();
    await button('Star selected').click();
    await button('Unstar Need two supervisors').waitFor();
    assert.equal(await page.evaluate(() => window.requests.filter(r => r.body?.starred === true).length), 1);
    await list.getByRole('checkbox').first().check();
    await button('Find CVs').click();
    await page.waitForFunction(()=>window.requests.some(r=>r.body?.action==='find-cvs'&&r.body.ids[0]==='incoming'));
    await page.getByText('Asha.pdf',{exact:true}).waitFor();
    assert.equal(await button('Import selected').isDisabled(),true);
    assert.match(await page.getByRole('link',{name:'Preview'}).first().getAttribute('href'),/cv-preview/);
    await page.getByLabel('Select this page').check();
    await page.getByLabel('Select Invoice.pdf').uncheck();
    assert.equal(await page.evaluate(()=>window.requests.some(r=>r.body?.action==='review-cvs')),false);
    await button('Import selected').click();
    await page.getByText(/1 queued for import/).waitFor();
    assert.deepEqual(await page.evaluate(()=>window.requests.find(r=>r.body?.action==='review-cvs').body.ids),['file0']);
    await page.getByLabel('Select Invoice.pdf').check();
    await button('Reject').click();
    await button('Rejected 1').click();
    await page.getByLabel('Select Invoice.pdf').check();
    await button('Restore selected').click();
    await page.getByText(/1 returned to review/).waitFor();
    await button('Candidates ready to add').click();
    await page.getByText(/No CVs are waiting/).waitFor();
    await button('Back to Inbox').click();
    await button('Search filters').click();
    await page.getByLabel('Search in',{exact:true}).selectOption('subject');
    await page.getByLabel('Has attachments').check();
    await page.getByLabel('Search email',{exact:true}).fill('NVite');
    await page.getByLabel('Sender',{exact:true}).fill('naukri.com');
    await button('Find CVs in all results').click();
    await page.waitForFunction(()=>window.requests.some(r=>r.body?.search?.q==='NVite'&&r.body.search.sender==='naukri.com'&&r.body.search.subject&&r.body.search.attachments));
    await button('Select all 51').click();
    await page.getByText('51 selected',{exact:true}).waitFor();
    await button('Next attachments').click();
    await page.getByLabel('Select Candidate 49.pdf').uncheck();
    await page.getByText('50 selected',{exact:true}).waitFor();
    await button('Clear').click();
    assert.equal(await button('Import selected').isDisabled(),true);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'CV review fits the viewport');
    await button('Back to Inbox').click();
    await button('Clear filters').click();
    await button('Clear search').click();
    if (width > 1000) await button('Split reading pane').click();
    await list.getByText('Need two supervisors', { exact: true }).click();
    await page.getByRole('link', { name: 'Download resume.pdf' }).waitFor();
    const frame=page.frameLocator('iframe[title="Formatted email"]');
    assert.equal(await frame.getByText('Open scorecard').getAttribute('href'),'https://example.test/scorecard');
    assert.equal(await frame.locator('script,img[src],img[onerror]').count(),0);
    assert.equal(await list.isVisible(), width > 1000);
    assert.equal(await page.evaluate(() => window.untrusted), undefined);
    await button('Back to the list').click();
    if (width < 800) await button('Toggle mail folders').click();
    await button('Inbox').click();
    await button('Search filters').click();
    await button('Clear filters').click();
    await button('Compose').click();
    const composer = page.getByRole('dialog', { name: 'New email' });
    await composer.waitFor();
    const prompt = page.getByPlaceholder('Describe your message');
    await prompt.fill('Stop this');
    await button('Generate draft').click();
    await button('Stop generating').click();
    await prompt.fill('Ask about availability');
    await prompt.press('Enter');
    const editor = page.getByRole('textbox', { name: 'Message', exact: true });
    await editor.getByText('Please confirm your availability.').waitFor();
    await button('Formatting options').click();
    await editor.focus();
    await page.keyboard.press('Control+a');
    await button('Bold').click();
    await button('Refine message').click();
    await page.getByRole('menuitem', { name: 'Shorten' }).click();
    await editor.getByText('Shorter draft').waitFor();
    await button('Undo AI edit').click();
    assert.equal(await editor.locator('b,strong').innerText(), 'Please confirm your availability.');
    await button('Redo AI edit').click();
    assert.equal(await editor.innerText(), 'Shorter draft');
    await button('Undo AI edit').click();
    await page.locator('#compose-to').fill('asha@example.com');
    await page.locator('#compose-to').press('Enter');
    await button('Save and close').click();
    await list.getByText('Availability', { exact: true }).click();
    await button('Open draft').click();
    await editor.locator('b,strong').waitFor();
    assert.equal(await editor.locator('b,strong').innerText(), 'Please confirm your availability.');
    assert.equal(await page.evaluate(() => window.requests.some(r => r.body?.action === 'send')), false);
    await button('Send').click();
    await composer.waitFor({state:'hidden'});
    assert.equal(await page.evaluate(()=>window.requests.filter(r=>r.body?.action==='send').length),1);

  });
});

test('recruitment email previews before sending and creates reviewed hiring drafts on desktop and phone', { timeout: 120000 }, async () => {
  await withMailbox(async (page, width) => {
      const input=page.getByLabel('Find candidate for email'),check=page.getByRole('button',{name:'Check emails',exact:true});
      await check.waitFor();const a=await input.boundingBox(),b=await check.boundingBox();assert.ok(a&&b);assert.equal(a.x<b.x+b.width&&a.x+a.width>b.x&&a.y<b.y+b.height&&a.y+a.height>b.y,false,'search and Check emails must not overlap');
      await page.getByRole('button',{name:'Mailbox and folder settings',exact:true}).click();
      await page.getByRole('dialog').getByLabel('Emails from date').waitFor();assert.equal(await page.getByRole('dialog').getByLabel('Mail folder').count(),1);
      await page.getByRole('dialog').getByRole('button',{name:'Close',exact:true}).click();
      await page.getByLabel('Find candidate for email').fill('Asha');
      await page.getByRole('button', { name: /Asha.*9876543210/ }).click();
      await page.getByRole('button', { name: 'Write to candidate' }).click();
      let dialog = page.getByRole('dialog');
      await dialog.getByLabel('Email subject').fill('Interview invitation');
      await dialog.getByLabel('Email message').fill('Please confirm your availability for an interview tomorrow.');
      await dialog.getByRole('button', { name: 'Save draft and review' }).click();
      await dialog.getByRole('button', { name: 'Send email', exact: true }).waitFor();
      assert.match(await dialog.innerText(), /To: asha@example.com/);
      assert.equal(await page.evaluate(() => window.requests.filter(r => r.body?.action === 'send').length), 0);
      await mkdir('scratch/recruitment-stage3', { recursive: true });
      await page.screenshot({ path: `scratch/recruitment-stage3/review-${width}.png`, fullPage: true });
      await dialog.getByRole('button', { name: 'Send email', exact: true }).click();
      await page.getByText('Email sent. It is listed in outgoing mail.').waitFor();
      assert.equal(await page.evaluate(() => window.requests.filter(r => r.body?.action === 'send').length), 1);
      assert.equal(await page.evaluate(() => window.requests.find(r => r.body?.action === 'send').body.reviewedAt), '2026-11-22T06:00:00.000Z');
      await page.getByRole('button', { name: 'Clear candidate' }).click();
      await page.getByRole('button', { name: 'Check emails', exact: true }).click();
      await page.getByRole('list', { name: 'Emails', exact: true }).getByText('Zoho Mail', { exact: true }).waitFor();
      await page.getByRole('list', { name: 'Emails', exact: true }).getByRole('button').filter({ hasText: 'Need two supervisors' }).click();
      dialog = page.getByRole('dialog');
      assert.equal(await page.evaluate(() => window.untrusted), undefined);
      await page.getByRole('button',{name:'Draft reply with AI',exact:true}).click();
      await page.getByRole('dialog').getByLabel('Email message').waitFor();
      assert.match(await page.getByRole('dialog').getByLabel('Email message').inputValue(),/Hello,\n\nThank you/);
      assert.equal(await page.evaluate(()=>window.requests.filter(r=>r.body?.action==='send').length),1,'AI prepares a draft without sending');
      await page.getByRole('dialog').getByRole('button',{name:'Close',exact:true}).click();
      await page.getByRole('button',{name:'Extract candidate profiles',exact:true}).click();
      await page.getByRole('button',{name:'Review profile',exact:true}).click();
      await page.getByRole('dialog').getByLabel('Full name *',{exact:true}).fill('Asha Reviewed');
      assert.equal(await page.evaluate(()=>window.requests.filter(r=>r.body?.action==='publish-profile').length),0);
      await page.getByRole('dialog').getByRole('button',{name:'Add candidate',exact:true}).click();
      await page.getByRole('button',{name:'Review profile',exact:true}).waitFor({state:'hidden'});
      assert.equal(await page.evaluate(()=>window.requests.find(r=>r.body?.action==='publish-profile').body.fields.fullName),'Asha Reviewed');
      await page.screenshot({path:`scratch/recruitment-stage3/inbox-${width}.png`,fullPage:true});
      await page.getByRole('button', { name: 'Create hiring request draft' }).click();
      dialog = page.getByRole('dialog');
      await dialog.getByLabel('Designation / role', { exact: true }).fill('Supervisor');
      await dialog.getByLabel('Number of openings').fill('2');
      await dialog.getByLabel('Maximum annual CTC (₹)').fill('600000');
      assert.equal(await page.evaluate(() => window.requests.filter(r => r.body?.action === 'requisition').length), 0);
      await page.screenshot({ path: `scratch/recruitment-stage3/request-${width}.png`, fullPage: true });
      await dialog.getByRole('button', { name: 'Create draft only' }).click();
      await page.getByText('Hiring request saved as a draft.', { exact: false }).waitFor();
      const sent = await page.evaluate(() => window.requests.find(r => r.body?.action === 'requisition').body);
      assert.equal(sent.fields.roleTitle, 'Supervisor'); assert.equal(sent.fields.positions, 2); assert.equal(sent.fields.submit, undefined);
  });
});
