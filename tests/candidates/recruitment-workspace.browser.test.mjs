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
import { verifyDirectorVendor } from './director-vendor.browser.mjs';

async function verifyHiring(browser, port, screenshots) {
 const access = { userId:'user', canRaise:true, canContactMatches:true, canOpenPosition:true, configured:true, seesAll:true, approverLevels:[] };
 const request = { id:'request-1', requisitionNo:'REQ-0264', roleTitle:'Workplace Operations Manager', positionId:'position-1',
  department:'Operations', location:'Mumbai', positions:1, requestType:'new', requiredSkills:['Vendor management','Budgeting'],
  status:'approved', raisedByName:'Mira Shah', submittedAt:'2026-12-01', decidedAt:'2026-12-05', budgetMinCtc:800000, budgetMaxCtc:1000000,
  justification:'Lead workplace operations across our Mumbai properties.', createdAt:'2026-12-01', updatedAt:'2026-12-05' };
 const card = { card_id:'due', interview_id:'round-1', candidate_name:'Ananya Rao', position_id:request.positionId,
  role_title:request.roleTitle, panel_name:'Aditi Rao', panel_names:['Aditi Rao','Karan Mehta'], round_name:'Operations interview',
  scheduled_at:'2026-12-05T08:30:00Z', mode:'Online', venue:'Video call', status:'done', own:true,
  submitted_at:null, overall:null, recommendation:null, comments:null, ratings:{} };
 const submitted = {...card,card_id:'filed', interview_id:'round-2', candidate_name:'Dev Iyer', scheduled_at:'2026-12-04T08:30:00Z',
  submitted_at:'2026-12-04T09:30:00Z', overall:4, recommendation:'Proceed', ratings:{'Role knowledge':4,Communication:4},
  comments:'Walked us through a vendor escalation and explained the weekly budget review.'};
 const future = {...card,card_id:'next',candidate_name:'Ria Desai',scheduled_at:'2026-12-08T09:00:00Z',status:'scheduled'};
 const nextRequest = {...request,id:'request-2',requisitionNo:'REQ-0266',roleTitle:'Facilities Coordinator',positionId:null,
  status:'submitted',currentLevel:'hr_head',ageDays:1,canDecide:true,raisedByName:'Karan Mehta'};
 for(const width of [1440,390]) {
  const page=await browser.newPage({viewport:{width,height:width===390?844:1000},reducedMotion:'reduce'});
  page.setDefaultTimeout(12000);
  try {
   const actions=[];
   let delivery=null, ranking=true, interviewReads=0, saved=false, failMatchesOnce=true, independentRanks=0;
   const confirmation=Promise.withResolvers(), refresh=Promise.withResolvers();
   const errors=[]; page.on('pageerror',e=>{errors.push(e.message);console.error(e.stack);});
   await page.route('**/api/**',async route=>{
    const u=new URL(route.request().url());
    let data=null;
    if(u.pathname.endsWith('/access')) data={hr:width===1440,configure:false,reports:width===1440,audit:false,requests:true};
    else if(u.pathname.endsWith('/can-raise')) data={canOpen:true,canRaise:width===1440};
    else if(u.pathname.endsWith('/interview-history')) {
     interviewReads++;
     const id=u.searchParams.get('card');
     data=id ? {notes:{summary:'The panel discussed how the candidate handles vendor escalations, tracks site budgets and plans staffing across properties.',
       sections:[{topic:'Workplace operations',points:['Reviewed an example of restoring a critical service with two vendors.']}],
       decisions:[],actions:['Follow up on the site handover schedule.']},
       analysis:id==='filed'?{summary:'The candidate gave specific examples of managing vendors and controlling costs.',
        overallSentiment:'Positive',interestLevel:'High',suggestedNextStep:'Explore budget ownership in the next round.'}:null} :
      {interviews:[card,future,submitted]};
    } else if(u.pathname==='/api/recruitment/matches/request-1'){
     if(route.request().method()==='GET' && failMatchesOnce) {
       failMatchesOnce=false;
       return route.fulfill({status:503,json:{error:'Could not load candidate matches'}});
     }
     if(route.request().method()==='POST') {
       const body=route.request().postDataJSON();
       actions.push(body);
       if(body.action==='rerun') ranking=true; else delivery='queued';
       data={queued:true};
     } else {
       const channels=u.searchParams.get('channel')==='both'?['email','whatsapp']:[u.searchParams.get('channel')||'whatsapp'];
       data={open:true,positionId:request.positionId,job:{status:ranking?'ranking':delivery?'sent':'ready',revision:'rev-'+actions.length},total:1,
         progress:{reviewed:ranking?8:12,total:12},unsent:delivery?0:1,resendable:delivery==='sent'?1:0,
         rows:[{id:'person-1',applicationId:'application-1',name:'Ananya Rao',score:94,unsent:!delivery,resendable:delivery==='sent',
           deliveries:Object.fromEntries(channels.map(c=>[c,{status:delivery}]))}]};
     }
    } else if(u.pathname==='/api/recruitment/matches/position-2'){
      data={open:true,positionId:'position-2',job:null,due:false,progress:{reviewed:0,total:0},rows:[],total:0,unsent:0,resendable:0};
      if(route.request().method()==='POST') {
        assert.deepEqual(route.request().postDataJSON(),{action:'rerun',revision:null});
        data={queued:true};
      }
    } else if(u.pathname.endsWith('/application-1')){
      data={record:{id:'application-1',candidateId:'person-1',fullName:'Ananya Rao',status:'new',location:'Mumbai',email:'ananya@example.test',
        phone:null,sheetId:null,role:'Manager',currentInhand:null,expectedInhand:null,totalExpMonths:null,relevantExpMonths:null,noticePeriodDays:null,deletedAt:null}};
    } else if(u.pathname.endsWith('/filter')) data={records:[],total:0,blankCount:0};
    else if(u.pathname.endsWith('/rank')) {independentRanks++;data={results:[]};}
    else if(u.pathname.endsWith('/understand')) data={approvedRequest:{id:request.id,title:request.roleTitle},filters:{},prefer:{},preferred:[],aiParsed:true,notices:[],summary:'Manage workplace operations.'};
    else if(u.pathname.endsWith('/positions/position-1')) data={position:{id:request.positionId,title:request.roleTitle,status:'open',approvedRequisitionId:request.id,filters:{},prefer:{},jdText:'Manage workplace operations.'}};
    else if(u.pathname.endsWith('/positions')) {
      data={positions:[{id:'position-1',title:request.roleTitle,approvedRequisitionId:request.id,department:'Operations',location:'Mumbai',status:'open',
        daysOpen:3,targetDays:30,inPipeline:0,openings:1,closedAt:null,counts:{},filters:{},prefer:{},budgetMaxInhand:null,matchId:request.id},
        {id:'position-2',title:'Standalone Designer',status:'open',daysOpen:1,targetDays:30,openings:1,counts:{},filters:{},prefer:{},matchId:'position-2'}]};
    } else if(u.pathname.endsWith('/recruiters')) {data={people:[]};
    } else if(u.pathname.endsWith('/requisitions')) {
      if(saved) await refresh.promise;
      data={requisitions:width===1440?(saved?[request]:[request,nextRequest]):[],access:width===1440?access:{...access,canRaise:false,canOpenPosition:false,canContactMatches:false,seesAll:false}};
    } else if(u.pathname.endsWith('/request-2')) data={requisition:{...nextRequest,currentLevel:'manager'},access,approvals:[],canDecide:true};
    else if(u.pathname.endsWith('/request-2/decide')){
      await confirmation.promise;
      saved=true;
      data={requisition:{...nextRequest,canDecide:false,currentApproverName:'HR reviewer'},visible:false};
    }
    else if(u.pathname.endsWith('/request-1')) data={requisition:request,access,approvals:[]};
    else if(u.pathname.endsWith('/last-change')) data={name:'Aditi Rao',at:'2026-12-05T10:00:00Z'};
    else if(u.pathname.endsWith('/stages')) data={stages:[],changes:[],counts:{}};
    else if(u.pathname.endsWith('/hiring-manager')) data={positions:[],departments:[]};
    await route.fulfill(data?{json:data}:{status:503,json:{error:'Unavailable in test environment'}});
   });
   await page.goto('http://127.0.0.1:'+port+'/test-org/recruitment?view=requisitions');
   await page.getByRole('group',{name:'Request priorities'}).waitFor();
   assert.equal(await page.getByRole('region',{name:'Interview history'}).count(),0);
   assert.equal(interviewReads,0);
   const nav=page.getByRole('navigation',{name:'Recruitment sections'});
   if(width===1440) {
    for(const label of ['Hiring','Onboarding','Exit Management']) await nav.getByRole('button',{name:label,exact:true}).waitFor();
    await page.getByRole('button',{name:'Decide on Facilities Coordinator'}).click();
    const decision=page.getByRole('region',{name:'Your decision'});
    await decision.getByRole('button',{name:'Approve',exact:true}).click();
    await decision.getByRole('button',{name:'Approve',exact:true}).last().click();
    await decision.getByRole('button',{name:'Saving decision…'}).waitFor();
    confirmation.resolve();
    await decision.waitFor({state:'hidden'});
    await page.getByText('Approved. Waiting on HR reviewer.',{exact:true}).waitFor();
    await page.getByRole('button',{name:'Decide on Facilities Coordinator'}).waitFor({state:'detached'});
    refresh.resolve();
   }
   await nav.getByRole('button',{name:'Interviews',exact:true}).click();
   await page.getByRole('button',{name:/Ananya Rao/}).waitFor();
   await page.evaluate(()=>document.fonts.ready);
   if(screenshots) await page.screenshot({path:resolve(screenshots,width===390?'hiring-mobile.png':'hiring-desktop.png')});
   if (width===1440 && screenshots) {
    await page.getByRole('button',{name:'Switch to dark theme'}).click();
    await page.waitForTimeout(350);
    await page.screenshot({path:resolve(screenshots,'hiring-dark.png')});
   }
   await page.getByRole('button',{name:/Ananya Rao/}).click();
   await page.getByText('Follow up on the site handover schedule.').waitFor();
   assert.equal(await page.getByText('Positive',{exact:true}).count(),0);
   await page.getByRole('button',{name:'Fill scorecard'}).waitFor();
   if(screenshots && width===1440) { await page.waitForTimeout(400); await page.screenshot({path:resolve(screenshots,'pending-scorecard.png')}); }
   await page.keyboard.press('Escape');
   await page.getByRole('button',{name:/Dev Iyer/}).click();
   await page.getByText('Explore budget ownership in the next round.').waitFor();
   if(screenshots && width===1440) { await page.waitForTimeout(400); await page.screenshot({path:resolve(screenshots,'submitted-scorecard.png')}); }
   await page.keyboard.press('Escape');
   if(width===390){
    assert.equal(await page.getByRole('button',{name:'Raise a request'}).count(),0);
    await page.goto('http://127.0.0.1:'+port+'/test-org/hiring-requests?interview=round-2');
    await page.getByRole('dialog',{name:/Dev Iyer/}).waitFor();
    await page.keyboard.press('Escape');
    await nav.getByRole('button',{name:'Hiring',exact:true}).click();
    await page.getByRole('group',{name:'Request priorities'}).waitFor();
    assert.equal(new URL(page.url()).searchParams.has('interview'),false);
    assert.equal(await page.getByRole('region',{name:'Interview history'}).count(),0);
    assert.deepEqual(errors,[]);continue;
   }
   await page.getByRole('link',{name:'Open request'}).click();
   const shortlist=page.getByRole('region',{name:'Candidate matches'});
   await shortlist.getByRole('alert').waitFor();
   assert.equal(await shortlist.getByText('Loading matches…',{exact:true}).count(),0);
   await shortlist.getByRole('button',{name:'Retry fetching matches'}).click();
   await shortlist.getByText('94%',{exact:true}).waitFor();
   assert.deepEqual(actions,[]);
   await shortlist.getByRole('button',{name:'Open profile for Ananya Rao'}).click();
   await page.getByRole('button',{name:'Refresh profile'}).waitFor();
   await page.keyboard.press('Escape');
   await page.getByRole('button',{name:'Refresh profile'}).waitFor({state:'detached'});
   await shortlist.getByRole('combobox',{name:'Send via'}).selectOption('both');
   const send=shortlist.getByRole('button',{name:'Send to available matches'});
   await send.waitFor();
   assert.equal(await shortlist.getByRole('progressbar').getAttribute('value'),'8');
   await page.getByRole('region',{name:'Candidate matches'}).scrollIntoViewIfNeeded();
   if(screenshots && width===1440) await page.screenshot({path:resolve(screenshots,'requisition-matches.png')});
   await send.click();
   await page.getByText('Email · queued',{exact:true}).waitFor();
   assert.deepEqual(actions,[{action:'send',channel:'both',revision:'rev-0'}]);
   ranking=false;
   delivery='sent';
   await page.goto('http://127.0.0.1:'+port+'/test-org/recruitment?view=positions');
   await page.getByRole('button',{name:'AI ranking for Standalone Designer'}).click();
   const standalone = page.getByRole('dialog',{name:'Standalone Designer'});
   await standalone.getByRole('button',{name:'Run AI analysis'}).click();
   await standalone.getByText('AI analysis queued.').waitFor();
   await page.keyboard.press('Escape');
   await page.getByRole('button',{name:'Open requisition for '+request.roleTitle}).click();
   const matches=page.getByRole('region',{name:'Candidate matches'});
   await matches.getByText('94%',{exact:true}).waitFor();
   await matches.getByRole('button',{name:'Resend application to Ananya Rao'}).click();
   await matches.getByText('WhatsApp · queued',{exact:true}).waitFor();
   assert.deepEqual(actions[1],{action:'resend',channel:'whatsapp',candidateId:'person-1',revision:'rev-1'});
   await matches.getByRole('button',{name:'Rerun AI analysis'}).click();
   await matches.getByText('Reviewed 8 of 12 résumés · 1 above 80%.',{exact:true}).waitFor();
   assert.deepEqual(actions[2],{action:'rerun',revision:'rev-2'});
   assert.equal(actions.length,3);
   await page.goto('http://127.0.0.1:'+port+'/test-org/recruitment?view=search');
   await page.getByText('Start from a role or a saved search').click();
   await page.getByLabel('Search for a saved position').selectOption('position-1');
   await matches.getByText('94%',{exact:true}).waitFor();
   await page.getByRole('button',{name:'Show filtered résumés'}).click();
   await page.getByRole('button',{name:'Rank with AI'}).click();
   await matches.getByText('94%',{exact:true}).waitFor();
   await page.goto('http://127.0.0.1:'+port+'/test-org/recruitment?view=search');
   await page.getByRole('button',{name:'Paste a job description'}).click();
   await page.locator('#cand-job').fill('Manage workplace operations.');
   await page.getByRole('button',{name:'Fill in the filters'}).click();
   await matches.getByRole('button',{name:'Open profile for Ananya Rao'}).waitFor();
   await matches.getByText('94%',{exact:true}).waitFor();
   assert.equal(independentRanks,0,'Search reads the same stored score instead of starting another AI run');
   assert.deepEqual(errors,[]);
  } finally { await page.close(); }
 }
}

async function buildWorkspace() {
 const root = process.cwd();
 return build({
  stdin: { contents: `import React from 'react'; import {createRoot} from 'react-dom/client'; import {usePathname} from 'next/navigation';
   import Workspace from './frontend/components/recruitment/workspace/RecruitmentWorkspace';
   import VendorPortal from './frontend/components/recruitment/VendorPortal';
   import SignIn from './app/(auth)/login/page';
   import {ThemeProvider} from './frontend/context/ThemeContext';
   import LegacyRequests from './app/(dashboard)/[orgId]/hiring-requests/page';
   import HrTickets from './app/(dashboard)/[orgId]/hr-tickets/page';
   const params=Promise.resolve({orgId:'test-org'});
   function App() {
    const path=usePathname();
    if(path==='/login') return <SignIn/>;
    if(path==='/recruitment-vendor') return <VendorPortal/>;
    if(path.endsWith('/hiring-requests')) return <LegacyRequests/>;
    if(path.endsWith('/hr-tickets')) return <HrTickets params={params}/>;
    return <Workspace orgId="test-org"/>;
   }
   createRoot(document.getElementById('root')).render(<ThemeProvider><App/></ThemeProvider>);`, loader:'tsx', resolveDir:root },
  bundle:true, write:false, format:'iife', platform:'browser', tsconfig:resolve('tsconfig.json'), define:{'process.env.NODE_ENV':'"development"','process.env.NEXT_PUBLIC_SUPABASE_URL':'"https://test.invalid"','process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY':'"browser-test"','process.env':'{}'},
  plugins:[{name:'test-host', setup(b){
   b.onResolve({filter:/^(next\/navigation|next\/link|.*\/context\/AuthContext|.*\/layout\/DashboardSidebar|.*\/hr\/HRTicketsContent)$/}, args=>({path:args.path,namespace:'host'}));
   b.onLoad({filter:/.*/,namespace:'host'}, args=>({loader:'jsx',resolveDir:root,contents:
    args.path.includes('AuthContext') ? `const role=new URLSearchParams(location.search).get('view')==='director'?'org_super_admin':'hr'; export const useAuth=()=>({user:{id:'user',email:'recruiter@example.com',user_metadata:{full_name:'Aditi Rao',role}},membership:{org_role:role},loading:false});` :
    args.path.includes('DashboardSidebar') ? `export const HR_SIDEBAR_ROLES=['hr']; export const EXIT_MANAGEMENT_SIDEBAR_ROLES=['manager_executive','org_super_admin'];` :
    args.path.includes('HRTicketsContent') ? `import React from 'react'; export default function Tickets(){return <h1>HR Helpdesk</h1>;}` :
    args.path==='next/link' ? `import React from 'react'; export default function Link(p){return <a {...p}/>}` :
    `import {useSyncExternalStore} from 'react'; const sub=f=>{addEventListener('popstate',f);return()=>removeEventListener('popstate',f)}; const replace=history.replaceState.bind(history); history.replaceState=(...args)=>{replace(...args);dispatchEvent(new PopStateEvent('popstate'))}; const router={replace(url){history.replaceState(null,'',url)},push(url){this.replace(url)}}; export const useRouter=()=>router; export const usePathname=()=>useSyncExternalStore(sub,()=>location.pathname); export const useSearchParams=()=>new URLSearchParams(useSyncExternalStore(sub,()=>location.search)); export const useParams=()=>({orgId:'test-org'});` }));
  }}]
 });
}

test('HR configures the chosen position and switches its saved workflow on mobile', {timeout:90000}, async()=>{
 const bundle=await buildWorkspace();
 const browser=await chromium.launch({headless:true,executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || ['C:/Program Files/Google/Chrome/Application/chrome.exe','/usr/bin/chromium'].find(existsSync)});
 try {
   const page=await browser.newPage({viewport:{width:1440,height:1000},reducedMotion:'reduce'});
   page.setDefaultTimeout(10000);
   const org='https://recruitment.test';
   const templateList=[],appliedWorkflows=new Map();
   const positions=['Operations Manager','Standalone Designer'].map((title,i)=>({id:'position-'+(i+1),title,status:'open',daysOpen:1,targetDays:30,openings:1,inPipeline:0,counts:{},filters:{},prefer:{}}));
   await page.route('**/*',async route=>{
    const u=new URL(route.request().url());
    let data;
    if(u.pathname==='/test-org/recruitment')return route.fulfill({contentType:'text/html',body:'<div id="root"></div><script src="/workspace.js"></script>'});
    if(u.pathname==='/workspace.js')return route.fulfill({contentType:'application/javascript',body:bundle.outputFiles[0].text});
    if(u.pathname.endsWith('/pipeline-workflows')) {
      const payload=route.request().method()==='POST'?route.request().postDataJSON():null;
      const positionId=payload?.positionId??u.searchParams.get('positionId');
      if(payload?.action==='save'){
        const template={id:'flow-1',family:'family-1',name:payload.name,revision:1,steps:payload.steps};
        templateList.push(template);data={template};
      } else if(payload?.action==='apply'){appliedWorkflows.set(positionId,payload.template);data={ok:true};}
      else data={templates:templateList,applied:templateList.find(t=>t.id===appliedWorkflows.get(positionId))??null,results:{},canEdit:true};
    } else if(u.pathname.endsWith('/members')) data={members:[]};
    else if(u.pathname.endsWith('/stages')) data={stages:[['sourced','Sourced','Sourced'],['l2_pending','L2 Pending','L2'],['director_pending','Director Round Pending','Director'],['offer','Offer Letter','Offer Letter']].map(([key,name,column])=>({key,name,column,kind:'progress',tone:'blue',hidden:false,whatsapp:false,needsRemark:false,message:null})),changes:[],counts:{}};
    else if(u.pathname.endsWith('/access')) data={hr:true,configure:false,requests:true,reports:true};
    else if(u.pathname.endsWith('/positions')) data={positions};
    else if(u.pathname.endsWith('/recruiters')) data={people:[]};
    await route.fulfill(data?{json:data}:{status:404,json:{error:'Unavailable in test'}});
   });
   await page.goto(org+'/test-org/recruitment?view=positions');
   await page.getByRole('button',{name:'Configure workflow for Standalone Designer'}).click();
   const workflows=page.getByRole('dialog',{name:'Position workflows',exact:true});
   await workflows.getByRole('button',{name:'Create workflow'}).click();
   const editor=page.getByRole('dialog',{name:'Create workflow',exact:true});
   await editor.getByLabel('Workflow name').fill('Design hiring');
   await editor.getByRole('button',{name:'Director',exact:true}).click();
   await editor.getByRole('button',{name:'Remove stage',exact:true}).click();
   await editor.getByRole('button',{name:'L2',exact:true}).click();
   await editor.getByRole('button',{name:'Add activity',exact:true}).click();
   await editor.getByLabel('Activity name',{exact:true}).fill('Portfolio review');
   await editor.getByRole('button',{name:'Save workflow',exact:true}).click();
   await page.getByRole('dialog',{name:'Apply Design hiring?'}).getByRole('button',{name:'Apply workflow'}).click();
   await page.getByRole('dialog',{name:'Apply Design hiring?'}).waitFor({state:'hidden'});
   assert.equal(appliedWorkflows.get('position-2'),'flow-1');
   assert.equal(appliedWorkflows.has('position-1'),false);
   await page.setViewportSize({width:390,height:844});
   const selector=page.getByRole('combobox',{name:'Position workflow',exact:true});
   await selector.locator('option[value="flow-1"]:checked').waitFor({state:'attached'});
   await selector.selectOption('');
   const reset=page.getByRole('dialog',{name:'Apply organization default?'});
   await reset.getByRole('button',{name:'Apply workflow'}).click();
   await reset.waitFor({state:'hidden'});
   assert.equal(appliedWorkflows.get('position-2'),null);
   await selector.locator('option[value=""]:checked').waitFor({state:'attached'});
   await selector.selectOption('flow-1');
   const reapply=page.getByRole('dialog',{name:'Apply Design hiring?'});
   await reapply.getByRole('button',{name:'Apply workflow'}).click();
   await reapply.waitFor({state:'hidden'});
   assert.equal(appliedWorkflows.get('position-2'),'flow-1');
 } finally {await browser.close();}
});

test('onboarding case links stay in Recruitment and survive reload', {timeout:90000}, async () => {
 const bundle = await buildWorkspace();
 const browser = await chromium.launch({headless:true, executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || ['C:/Program Files/Google/Chrome/Application/chrome.exe','/usr/bin/chromium'].find(existsSync)});
 try {
  const page = await browser.newPage();
  page.setDefaultTimeout(8000);
  let caseOnly = false;
  const row = {id:'current',started_at:'2026-12-01',person:{name:'Current hire'},checklist:[],managed:true};
  await page.route('https://recruitment.test/**', async route => {
   const url = new URL(route.request().url());
   if (url.pathname==='/recruitment') return route.fulfill({contentType:'text/html',body:`<div id="root"></div><script>${bundle.outputFiles[0].text.replace(/<\/script/gi,'<\\/script')}</script>`});
   if (url.pathname==='/api/recruitment/access') return route.fulfill({status:caseOnly?403:200,json:caseOnly?{error:'Forbidden'}:{hr:true}});
   if (url.pathname==='/api/candidates/onboarding') return route.fulfill({json:{workflowEnabled:true,rows:[row,{...row,id:'earlier',managed:false,finalized_at:'2026-12-02'}]}});
   if (url.pathname==='/api/hr/onboarding') return route.fulfill({json:url.searchParams.has('id')
    ? {id:'current',profile:{name:'Current hire'},flow:{phase:'documents'},permissions:{},documents:[],tasks:[],letters:[],history:[]}
    : {rows:[{id:'current',name:'Current hire',phase:'documents'}],counts:{documents:1},total:1,canAdd:!caseOnly,people:[],sites:[]}});
   await route.fulfill({status:404,json:{error:'Unavailable in test'}});
  });
  await page.goto('https://recruitment.test/recruitment?view=onboarding');
  const rail = page.locator('#recruitment-nav-onboarding');
  await page.getByRole('link',{name:'Open onboarding cases'}).click();
  await page.getByRole('button',{name:/Current hire/}).click();
  await page.reload();
  await page.getByRole('heading',{name:'Current hire'}).waitFor();
  assert.equal(new URL(page.url()).pathname,'/recruitment');
  assert.equal(await rail.getAttribute('aria-current'),'page');
  await rail.click();
  await page.getByRole('link',{name:'Open case',exact:true}).click();
  await page.getByRole('heading',{name:'Current hire'}).waitFor();
  await rail.click();
  await page.getByRole('button',{name:'Onboarding Status',exact:true}).click();
  await page.getByRole('button',{name:'Review status'}).click();
  await page.getByRole('link',{name:'Continue joining case'}).click();
  await page.getByRole('button',{name:'Review selected historical handoff'}).waitFor();
  assert.equal(new URL(page.url()).searchParams.get('legacy'),'earlier');
  await page.locator('#recruitment-nav-offers').click();
  assert.equal(new URL(page.url()).search,'?view=offers');
  caseOnly=true;
  await page.goto('https://recruitment.test/recruitment?view=onboarding&onboarding=cases&case=current');
  await page.getByRole('heading',{name:'Current hire'}).waitFor();
  assert.equal(await rail.getAttribute('aria-current'),'page');
  assert.equal(await page.locator('#recruitment-nav-candidates').count(),0);
 } finally {await browser.close();}
});

test('recruitment navigation, layouts, theme and responsive error states', { timeout: 180000 }, async () => {
 const bundle=await buildWorkspace();
 const css=(await postcss([tailwind()]).process((await readFile('app/globals.css','utf8')).replace('@import "tailwindcss";', '@import "tailwindcss" source(none);\n@source "../frontend/components";\n@source "./(auth)/login/page.tsx";'),{from:resolve('app/globals.css')})).css;
 const manrope=await readFile('public/fonts/manrope/Manrope-Variable.ttf');
 const logo=await readFile('public/autopilot-logo-new.png');
 const server=createServer((req,res)=>{
  const url=new URL(req.url,'http://localhost');
  if(url.pathname==='/autopilot-logo-new.png'||(url.pathname==='/_next/image'&&url.searchParams.get('url')==='/autopilot-logo-new.png')) { res.setHeader('content-type','image/png');res.end(logo);return; }
  if(req.url==='/fonts/manrope/Manrope-Variable.ttf') { res.setHeader('content-type','font/ttf');res.end(manrope);return; }
  res.setHeader('content-type','text/html');res.end(`<style>${css}</style><div id="root"></div><script>${bundle.outputFiles[0].text.replace(/<\/script/gi,'<\\/script')}</script>`);
 });
 await new Promise(done=>server.listen(0,'127.0.0.1',done));
 let browser;
 try {
  browser=await chromium.launch({headless:true,executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || ['C:/Program Files/Google/Chrome/Application/chrome.exe','/usr/bin/chromium'].find(existsSync)});
  const screenshots = process.env.RECRUITMENT_SCREENSHOTS;
  await verifyDirectorVendor(browser,server.address().port,process.env.DIRECTOR_VENDOR_SCREENSHOTS);
  if(process.env.DIRECTOR_VENDOR_ONLY) return;
  if (screenshots) await mkdir(screenshots,{recursive:true});
  await verifyHiring(browser, server.address().port, screenshots);
  if (process.env.HIRING_WORKFLOW_ONLY) return;
  for(const width of [1440,390]) {
   const page=await browser.newPage({viewport:{width,height:1000},reducedMotion:'reduce'});
   page.setDefaultTimeout(10_000);
   const errors=[]; page.on('pageerror',e=>{errors.push(e.message); console.error(e.stack)});
   if (width===390) await page.addInitScript(() => {
    const timeout=AbortSignal.timeout;
    let first=true;
    AbortSignal.timeout=ms=>{
     if (first && ms===15_000) { first=false; return timeout.call(AbortSignal,100); }
     return timeout.call(AbortSignal,ms);
    };
   });
   const candidate = {id:'candidate-1',candidateId:'person-1',fullName:'Asha Rao',email:'asha@example.com',phone:'9876543210',currentDesignation:'Facility Manager',currentOrganization:'Example Ltd',location:'Mumbai',role:'Senior Facility Manager',status:'in_process',totalExpMonths:72,relevantExpMonths:48,noticePeriodDays:30,currentInhand:50000,expectedInhand:65000,sheetId:null,sheetName:null,sourceRow:null,candidateSource:'Referral',sourcingDate:'2026-11-20',remark:null,createdAt:'2026-11-20',updatedAt:'2026-11-25',deletedAt:null,indexed:true};
   candidate.currentAnnualCtc=800000;
   candidate.hasJobApplication=true;
   candidate.extras={industry:'Workplace operations',ugQualification:'B.Com',pgQualification:'MBA',degreeYear:2021,
    institute:'Example University',preferredLocations:['Mumbai','Pune'],skills:['Budget control','Facility management','Procurement','Reporting','SAP','Excel','Team coordination','Security','Vendor management']};
   candidate.customFields={jobChangeReason:'Looking for a position with broader responsibilities across multiple locations. '.repeat(8)+'Available for a new role.'};
   const stages=[{key:'screening',name:'Screening',column:'Screening',kind:'progress',tone:'violet',whatsapp:false,message:null,needsRemark:false,hidden:false},{key:'interview',name:'Interview',column:'Interview',kind:'progress',tone:'teal',whatsapp:false,message:null,needsRemark:false,hidden:false}];
   stages.push(
    {...stages[0],key:'pending_approval',name:'Pending Approval',column:'Approval',tone:'amber'},
    {...stages[0],key:'approval_granted',name:'Approval Granted',column:'Approval',tone:'green'},
   );
   const position={id:'position-1',title:'Senior Facility Manager',status:'open',department:'Operations',location:'Mumbai',employmentType:'full_time',createdAt:'2026-11-20',daysOpen:6,targetDays:30,inPipeline:1,counts:{screening:1},filters:{},prefer:{},summary:'Lead workplace operations and a growing facilities team.',openings:2,recruiterId:null,budgetMin:null,budgetMax:null};
   Object.assign(position,{filters:{expMin:4,expMax:10,notice:['15'],keywords:[{text:'Facility management',required:true,alts:[]}]},
    budgetMinInhand:50000,budgetMaxInhand:60000,education:'Graduate',interviewRounds:['First round','Second round','Final round']});
   const offer={id:'offer-1',candidateName:'Asha Rao',candidateId:'person-1',positionTitle:position.title,positionId:position.id,status:'pending',proposedCtc:780000,bandMin:600000,bandMax:900000,variancePct:null,breakup:{},joiningDate:'2026-12-15',canDecide:true,currentLevel:'hr_head',letterGaps:[],events:[],createdAt:'2026-11-25'};
   const member={id:'member-1',positionId:position.id,candidateId:candidate.candidateId,applicationId:candidate.id,record:candidate,stage:'screening',stageChangedAt:'2026-11-10',addedAt:'2026-11-10',remark:null};
   const today=new Date().toLocaleDateString('en-CA',{timeZone:'Asia/Kolkata'});
   const hire={id:'offer-onboarding',case_id:null,offer_id:'offer-onboarding',candidate_id:candidate.candidateId,
    person:{name:'Dev Joshi',email:'dev@example.test',role:position.title,department:position.department},
    offer_status:'joined',joining_date:today,revision:0,checklist:[],started_at:null,finalized_at:null,activated_at:null,cancelled:false};
   let hireRemoved=false;

   let exitOnly=false;
   let activityCleared=false;
   const resetPositions=[{id:position.id,title:position.title,location:position.location},{id:'position-2',title:'Design Manager',location:'Pune'}];
   let resetAttempts=0;
   let archivedIds=['archived-1','archived-2'];
   const erasureBatches=[];
   const interviews=[
    {id:'interview-1',candidateName:'Asha Rao',round:'First round',at:`${today}T10:00:00+05:30`},
    {id:'interview-2',candidateName:'Priya Shah',round:'Final round',at:`${today}T12:00:00+05:30`},
   ].map(iv=>({...iv,applicationId:candidate.id,positionTitle:position.title,mode:'online',status:'scheduled',joinPath:'/meet/example',panel:[],canManage:true}));
   const scheduled={id:'history-1',followUpId:'interview-1',positionId:position.id,positionTitle:position.title,round:'First round',
    at:`${today}T10:00`,mode:'online',status:'scheduled',scorecards:[],interviewerIds:[],joinUrl:'/meet/example'};
   let hiringAllowed = false;
   let accessReads=0, summaryReads=0, pipelineReads=0, pendingDrop, applicationSend;
   let otherInterviews=[];
   const workflows=[];
   let appliedWorkflow=null;
   let applicationSubmitted=false;
   let reminderRule={enabled:true,minutes:180,channels:['app'],recipients:['recruiter']};
   let sharedCalculator={version:0,draft:null};
   await page.route('**/api/**',async route=>{
    const url=route.request().url();
    let body;
    if(url.includes('/recruitment/can-raise?')) body={canRaise:hiringAllowed};
    else if(url.includes('/recruitment/access?')) {
     accessReads++;
     if (exitOnly) return route.fulfill({status:403,json:{error:'Forbidden'}});
     if (accessReads<=2 && width===1440) return route.fulfill({status:503,json:{error:'Test access failure'}});
     if (accessReads===1 && width===390) return; // Let the client's short first deadline expire.
     body={hr:true,configure:true,reports:true,audit:true,privacy:true,requests:true};
    }
    else if(/\/candidate-[12]\/positions\?/.test(url)) body={memberships:[]};
    else if(url.includes('/application-reminders')) {
     const row={id:'link-1',full_name:'Sonia Roy',phone:'2025550140',position:position.title,due_at:new Date(Date.now()-600000).toISOString(),submitted_at:applicationSubmitted?new Date().toISOString():null};
     if(route.request().method()==='PUT'){reminderRule=route.request().postDataJSON().rule;body={ok:true};}
     else if(new URL(url).searchParams.has('id')){applicationSubmitted=true;body={item:{...row,submitted_at:new Date().toISOString()}};}
     else body={items:applicationSubmitted?[]:[row],total:applicationSubmitted?0:1,waiting:0,submitted:applicationSubmitted?1:0,rule:reminderRule,canConfigure:true,history:[]};
    }
    else if(url.includes('/ctc-draft')) {
     if (route.request().method()==='PUT') {
      const {candidateId,draft,version}=route.request().postDataJSON();
      assert.equal(candidateId,candidate.candidateId);
      assert.equal(version,sharedCalculator.version);
      sharedCalculator={version:version+1,draft};
     } else assert.equal(new URL(url).searchParams.get('candidateId'),candidate.candidateId);
     body=sharedCalculator;
    }
    else if(url.includes('/positions?')) body={positions:[position]};
    else if(url.includes('/members?')) {
     if (++pipelineReads===1 && width===1440) return route.fulfill({status:503,json:{error:'Test pipeline failure'}});
     body={members:[member]};
    }
    else if(url.endsWith('/members/member-1') && route.request().method()==='PATCH') {
     const move=route.request().postDataJSON();
     const accepted=await new Promise(resolve=>{pendingDrop={move,resolve};});
     if (!accepted) return route.fulfill({status:409,json:{error:'Mark screening complete in Calls before moving this candidate forward.'}});
     member.stage=move.stage;
     body={member:{...member},notification:null,screening:null};
    }
    else if(url.includes('/stages?')) body={stages,changes:[],counts:{}};
    else if(url.includes('/resumes/summary?')) { summaryReads++; body={total:0,totalBytes:0,devices:[],linked:0,unlinked:0,textPending:0,scanPending:0,extractPending:0,unreadable:0,rejected:0,other:0}; }
    else if(url.includes('/resumes?')) body={files:[{id:'resume-1',fileName:'asha.pdf',fileSize:1024,candidateId:candidate.candidateId,
     candidateName:candidate.fullName,textStatus:'ready',sourceKind:'employee_referral',sourceName:'Dev Shah',createdAt:'2026-11-30'}],referralName:'Dev Shah',total:1,page:1,pageSize:20};
    else if(url.includes('/enrichment?')) body={fields:{'Original: Candidate Name':'unverified@example.com'},conflicts:[],resumes:[]};
    else if(url.includes('/pipeline-workflows?')) body={applied:appliedWorkflow,templates:workflows,results:{},canEdit:true};
    else if(url.endsWith('/pipeline-workflows')){
     const request=route.request().postDataJSON();
     if(request.action==='save'){
      assert.equal(request.base,null);
      const t={name:request.name,steps:request.steps,id:'template-'+workflows.length,revision:1};
      workflows.push(t);body={template:t};
     } else {
      assert.equal(request.expected,appliedWorkflow?.id??null);
      appliedWorkflow=workflows.find(t=>t.id===request.template);body={ok:true};
     }
    }
    else if(url.includes('/screening?')) body={questions:[],views:[{positionId:position.id,positionTitle:position.title,stage:"screening_pending",review:null,
     screening:{id:'screening-1',status:'answered',answers:{}}}]};
    else if(url.includes('/calls?')) body={calls:[]};
    else if(url.includes('/approval-workflow?')) body={positions:[]};
    else if(new URL(url).pathname==='/api/candidates/candidate-1/actions' && route.request().method()==='POST') {
     const request=route.request().postDataJSON();
     if(request.action==='preview_reset') {
      assert.deepEqual(request,{orgId:'test-org',action:'preview_reset'});
      body={positions:resetPositions};
     } else {
      assert.deepEqual(request,{orgId:'test-org',action:'reset',positionIds:resetPositions.map(position=>position.id)});
      if(++resetAttempts===1) {
       resetPositions.push({id:'position-3',title:'Design Lead',location:null});
       return route.fulfill({status:409,json:{error:'The candidate’s positions changed. Review the updated list before confirming.'}});
      }
      activityCleared=true;
      body={cleared:2};
     }
    }
    else if(url.includes('/actions?')) body={actions:activityCleared?[]:[
     {id:'sheet-note',action:'remark',remark:'Imported salary notes',meta:{source:'sheet'},at:'2026-11-30'},
     {id:'manual-note',action:'remark',remark:'Recruiter feedback',meta:{bullets:[{label:'Feedback',value:'Good candidate'}]},at:'2026-11-30',byName:'Aditi Rao'},
    ]};
    else if(url.includes('/applications?')) body={total:1,applications:[
     {id:'response-1',positionTitle:position.title,createdAt:'2026-11-30T10:30:00+05:30',answers:{notice:20},questionLabels:{notice:'Notice period (days)'}},
    ]};
    else if(url.includes('/outreach/settings?')) body={settings:{templates:[{id:'wa_job_opening',channel:'whatsapp'},{id:'email_job_opening',channel:'email'}]}};
    else if(url.includes('/outreach/campaigns?')) body={campaigns:[],mailboxes:[{id:'mailbox',address:'recruitment@example.com'}]};
    else if(url.endsWith('/outreach/campaigns')) {
     applicationSend=route.request().postDataJSON();
     if(applicationSend.action==='preview')return route.fulfill({json:{values:{role:'Intern - Tech'},whatsappTemplate:{body:'Role: {{role}}',params:['role']},whatsapp:'Role: Intern - Tech',email:null,gaps:[]}});
     body={done:true,campaign:{status:'done',counts:{sent:1,failed:0,unknown:0,skipped:0,queued:0,sending:0}}};
    }
    else if(url.includes('/recruiters?')) body={people:[]};
    else if(url.includes('/dashboard?')) body={activeCandidates:2,interviewWeek:[{date:today,count:2}],spotlight:[{record:candidate,position,column:'Screening',member:{id:'member-1',score:null}},{record:{...candidate,id:'candidate-2',candidateId:'person-2',fullName:'Priya Shah'},position,column:'Interview',member:{id:'member-2',score:{overall:4,scorecards:1,rounds:[{round:'HR',overall:4,scorecards:1}]}}}],roles:[{...position,recruiterName:null,ageing:false,byColumn:[1,0],rejectedByColumn:[0,0],nextAction:'Review screening candidates'}],funnel:[{column:'Screening',count:1,rejected:0},{column:'Interview',count:0,rejected:0}],sources:[{source:'Referral',count:1}],today:{interviews:interviews.filter(iv=>iv.status!=='cancelled'),scorecardsPending:[],waiting:[],offersAwaiting:[]},metrics:null};
    else if(url.includes('/interviews?people=organization') || url.includes('&people=organization')) body={people:[{id:'panel-1',name:'Vikram Desai',department:'Operations'}]};
    else if(url.includes('/interviews?')) body={interviews:url.includes('candidateId=')?[scheduled,...otherInterviews]:interviews.filter(iv=>iv.status!=='cancelled')};
    else if(url.endsWith('/interviews/follow-up')) {
     const {id,status,interviewerId}=route.request().postDataJSON();
     if (interviewerId) {
      scheduled.interviewerIds=[interviewerId];
      scheduled.scorecards=[{id:'scorecard-1',panelName:'Vikram Desai',submittedAt:null}];
      body={sent:{to:'interviewer',channel:'email',name:'Vikram Desai',ok:true,note:null}};
     } else {
      interviews.find(iv=>iv.id===id).status=status;
      body={status,told:0};
     }
    }
    else if(url.includes('/offers?')) body=url.includes('handovers=')?{handovers:[]}:{offers:[offer,{...offer,id:'offer-2',candidateName:'Priya Shah',canDecide:false}]};
    else if(new URL(url).pathname==='/api/hr/exits') body=new URL(url).searchParams.has('alumni')?[]:{rows:[],risks:0,total:0,self:'self',ops:true,people:[],replacementChoices:[]};
    else if(new URL(url).pathname==='/api/hr/exit-management') {
     body=new URL(url).searchParams.has('caseId')
      ? {row:{id:'exit-1',employee_name:'Dev Joshi',employee_code:'E001',source:'administrative',status:'active',revision:0},tasks:[]}
      : {userId:'user',canManage:!exitOnly,canManageAccess:!exitOnly,today,config:{reasons:[],questions:[],shortNoticeQuestions:[],feedbackQuestions:[]},cases:[],assigned:[],people:[]};
    }
    else if(new URL(url).pathname==='/api/candidates/onboarding') {
     if(route.request().method()==='POST') {
      const action=route.request().postDataJSON();
      if(action.action==='remove') {
       assert.equal(action.id,hire.id);
       hireRemoved=true;
       return route.fulfill({json:{removed:1}});
      }
      if(action.action==='start') Object.assign(hire,{id:'onboarding-case',case_id:'onboarding-case',started_at:today});
      if(action.action==='setup') Object.assign(hire,{joining_date:action.joiningDate,checklist:action.items.map(i=>({...i,status:'pending'})),finalized_at:action.finalize?today:null});
      if(action.action==='review') hire.checklist.find(i=>i.id===action.itemId).status=action.status;
      if(action.action==='activate') {assert.equal(action.actualJoiningDate,today);hire.activated_at=today;hire.actual_joining_date=today;}
      hire.revision++;
      body={row:hire};
     } else body={rows:hireRemoved?[]:[hire],canActivate:true,canRemove:true,today};
    }
    else if(new URL(url).pathname==='/api/candidates') {
     const records=new URL(url).searchParams.get('deleted')==='1'
      ? archivedIds.map(id=>({...candidate,id,candidateId:`person-${id}`,fullName:`Archived ${id.at(-1)}`,deletedAt:'2026-12-01'}))
      : [candidate,{...candidate,id:'candidate-2',candidateId:'person-2',fullName:'Priya Shah'}];
     body={records,total:records.length,page:1,pageSize:50,canRemoveData:true};
    }
    else if(new URL(url).pathname==='/api/candidates/remove-data') {
     if(route.request().method()==='GET') body={recordIds:archivedIds};
     else {
      const {recordIds,reason}=route.request().postDataJSON();
      assert.equal(reason,'Clear archived test profiles');
      erasureBatches.push(recordIds);
      const results=recordIds.map(recordId=>recordId==='archived-2'&&erasureBatches.length===1
       ? {recordId,error:'Some files could not be removed.'} : {recordId});
      archivedIds=archivedIds.filter(id=>!results.some(result=>result.recordId===id&&!result.error));
      body={results};
     }
    }
    else if(['/api/candidates/candidate-1','/api/candidates/person-1'].includes(new URL(url).pathname)) body={record:activityCleared?{...candidate,status:'new'}:candidate,canRemoveData:true};
    else if(url.includes('/sheets?')) body={sheets:[]};
    else if(url.includes('/requisitions?')) body={requisitions:[{id:'request-1',requisitionNo:'REQ-001',canDecide:true,status:'submitted',currentLevel:'hr_head',currentApproverName:'Aditi Rao',roleTitle:'Facility Executive',department:'Operations',location:'Mumbai',positions:2,ageDays:3,budgetMinCtc:400000,budgetMaxCtc:600000,submittedAt:'2026-11-23',requiredSkills:[]}],access:{configured:true,userId:'user',approverLevels:['hr_head'],seesAll:true,canRaise:true},departments:['Operations']};
    if(url.includes('/dashboard/briefing'))body={text:'Your recruitment briefing from current work.'};
    if(body?.today){body.myWork=body.today;body.myInterviewWeek=body.interviewWeek;body.myRoleIds=[position.id];}
    return route.fulfill({status:body?200:503,contentType:'application/json',body:JSON.stringify(body || {error:'Could not load this section. Try again.'})});
   });
   await page.goto(`http://127.0.0.1:${server.address().port}/test-org/recruitment${width===390?'?view=pipeline':''}`);
   if (width===1440) {
    await page.getByRole('alert').getByText('Test access failure').waitFor();
    assert.equal(accessReads,2,'a persistent 503 uses one automatic retry');
    await page.getByRole('button',{name:'Try again'}).waitFor();
    await page.evaluate(()=>dispatchEvent(new Event('online')));
   } else {
    await page.getByRole('heading',{name:'Pipeline',exact:true,level:1}).waitFor();
    assert.equal(accessReads,2,'the workspace retries and opens the requested tab after a timeout');
    await page.locator('#recruitment-nav-home').click();
   }
   await page.getByRole('tab',{name:'Overview',exact:true}).waitFor();
   await page.evaluate(()=>document.fonts.ready);
   assert.ok(await page.evaluate(()=>document.fonts.check('16px Manrope')));
   assert.equal(await page.evaluate(()=>getComputedStyle(document.body).getPropertyValue('--primary').trim()), '#087f9c');
   assert.equal(await page.locator('.recruitment-header h1').evaluate(el=>getComputedStyle(el).fontWeight), '800');
   assert.equal(await page.evaluate(()=>getComputedStyle(document.body).getPropertyValue('--success').trim()), '#15803d');
   assert.equal(await page.locator('#recruitment-nav-home').getAttribute('aria-current'),'page');
   const followups=page.getByRole('region',{name:'Applications to follow up'});
   await followups.getByRole('button',{name:'Reminder settings'}).click();
   const reminderDialog=page.getByRole('dialog',{name:'Reminder settings'});
   await reminderDialog.getByLabel('Time limit').fill('4');
   await reminderDialog.getByLabel('Email',{exact:true}).check();
   await reminderDialog.getByRole('button',{name:'Save'}).click();
   await followups.getByText('Reminder settings saved').waitFor();
   assert.equal(reminderRule.minutes,240);
   assert.deepEqual(reminderRule.channels,['app','email']);
   await followups.getByRole('button',{name:/Call Sonia Roy/}).click();
   await followups.getByText('Sonia Roy · Submitted').waitFor();
   await followups.getByText('No overdue applications.').waitFor();
   await page.getByRole('tab',{name:'Overview',exact:true}).focus();
   await page.keyboard.press('End');
   assert.equal(await page.getByRole('tab',{name:'Insights',exact:true}).getAttribute('aria-selected'),'true');
   await page.keyboard.press('Home');
   for (const [tab, region] of [['Pipeline','Pipeline flow'],['Interviews','Next interview'],['Insights','Where candidates come from']]) {
    await page.getByRole('tab',{name:tab,exact:true}).click();
    await page.getByRole('region',{name:region,exact:true}).waitFor();
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),`${tab} fits ${width}px`);
    if (screenshots) await page.screenshot({path:`${screenshots}/hub-${tab.toLowerCase()}-${width}.png`,fullPage:true});
   }
   if (width===1440) {
    await page.getByRole('tab',{name:'Interviews',exact:true}).click();
    const lineup=page.getByRole('region',{name:"Today's line-up"});
    const details=page.getByRole('region',{name:'Interview details'});
    await lineup.getByRole('button',{name:/Asha Rao/}).click();
    await details.getByRole('button',{name:'Open interviews & scorecards'}).click();
    const profile=page.getByRole('dialog');
    await profile.getByRole('button',{name:'Add interviewer',exact:true}).click();
    await profile.getByLabel('Interviewer',{exact:true}).selectOption('panel-1');
    const add=page.waitForRequest(req=>req.url().endsWith('/interviews/follow-up') && req.method()==='PATCH');
    await profile.getByRole('button',{name:'Add and send invite',exact:true}).click();
    assert.deepEqual((await add).postDataJSON(),{orgId:'test-org',id:'interview-1',interviewerId:'panel-1'});
    await profile.getByText('Vikram Desai',{exact:true}).waitFor();
    await page.keyboard.press('Escape');
    await profile.waitFor({state:'hidden'});
    await details.getByRole('button',{name:'Mark done'}).click();
    await details.getByText('Done',{exact:true}).waitFor();
    assert.equal(await details.getByRole('link',{name:'Join the call'}).count(),0);
    assert.equal(await page.getByText('Hybrid',{exact:true}).count(),0);
    await lineup.getByRole('button',{name:/Priya Shah/}).click();
    page.once('dialog',dialog=>dialog.accept());
    await details.getByRole('button',{name:'Cancel interview'}).click();
    await details.getByRole('status').getByText('Interview cancelled.').waitFor();
    assert.equal(await lineup.getByRole('button',{name:/Priya Shah/}).count(),0);
   }
   await page.getByRole('tab',{name:'Candidates',exact:true}).click();
   const spotlight=page.getByRole('region',{name:'Candidate spotlight',exact:true});
   await spotlight.getByRole('heading',{name:'Asha Rao',exact:true}).waitFor();
   await page.getByRole('group',{name:'Filter by stage'}).getByRole('button',{name:'Screening'}).click();
   await spotlight.getByRole('heading',{name:'Asha Rao',exact:true}).waitFor();
   await page.getByRole('group',{name:'Filter by stage'}).getByRole('button',{name:'All',exact:true}).click();
   await page.getByRole('region',{name:'Candidate matches',exact:true}).getByRole('button',{name:'Priya Shah',exact:true}).click();
   await spotlight.getByText('4/5 interview rating',{exact:true}).waitFor();
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),`Candidates fits ${width}px`);
   if (screenshots) await page.screenshot({path:`${screenshots}/hub-candidates-${width}.png`,fullPage:true});
   await spotlight.getByRole('button',{name:'Open profile',exact:true}).click();
   await page.getByRole('dialog').waitFor();
   await page.keyboard.press('Escape');
   await page.getByRole('dialog').waitFor({state:'hidden'});
   await page.getByRole('tab',{name:'Overview',exact:true}).click();
   // Owner 2026-11-30: ECHO's strip is the briefing on Home; the Hub's own card is gone.
   await page.getByRole('region',{name:'ECHO briefing',exact:true}).waitFor();
   assert.equal(await page.getByRole('region',{name:'ECHO briefing',exact:true}).evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(255, 255, 255)');
   assert.equal(await page.getByRole('region',{name:'Daily briefing',exact:true}).count(),0);
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),`home fits ${width}px`);
   if (screenshots) await page.screenshot({path:`${screenshots}/home-${width}.png`,fullPage:true});
   await page.locator('#recruitment-nav-positions').click();
   await page.getByRole('button',{name:'Senior Facility Manager',exact:true}).waitFor();
   assert.equal(summaryReads,0,'the workspace does not request unused resume badges');
   assert.equal(new URL(page.url()).searchParams.get('view'),'positions');
   await page.getByRole('button',{name:'List view',exact:true}).click();
   assert.equal(await page.locator('[data-job-layout]').getAttribute('data-job-layout'),'list');
   await page.getByRole('searchbox',{name:'Search jobs',exact:true}).fill('Senior');
   await page.locator('#recruitment-nav-home').click();
   await page.locator('#recruitment-nav-positions').click();
   assert.equal(await page.getByRole('searchbox',{name:'Search jobs',exact:true}).inputValue(),'Senior');
   await page.getByRole('button',{name:'Grid view',exact:true}).click();
   await page.getByRole('button',{name:/Past the hiring target/}).click();
   await page.getByText('No job matches that', {exact:true}).waitFor();
   await page.getByRole('button',{name:/Roles in this view/}).click();
   await page.getByRole('button',{name:'Senior Facility Manager',exact:true}).waitFor();
   if (screenshots) await page.screenshot({path:`${screenshots}/positions-${width}.png`,fullPage:true});
   const launchRequest = page.getByRole('button',{name:'Hiring request',exact:true});
   assert.equal(await launchRequest.count(),0);
   hiringAllowed = true; await page.evaluate(()=>window.dispatchEvent(new Event('hiring-permissions-changed')));
   await launchRequest.waitFor();
   hiringAllowed = false; await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
   await launchRequest.waitFor({state:'hidden'});
   hiringAllowed = true; await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
   await launchRequest.click();
   await page.getByRole('button',{name:'Raise a request',exact:true}).waitFor();
   assert.equal(new URL(page.url()).pathname,'/test-org/recruitment');
   assert.equal(new URL(page.url()).searchParams.get('view'),'requisitions');
   assert.equal(await page.getByRole('link',{name:'Back to dashboard',exact:true}).count(),0);
   await page.getByRole('button',{name:'Raise a request',exact:true}).click();
   await page.getByRole('dialog',{name:'Raise a hiring request',exact:true}).waitFor();
   await page.getByRole('dialog',{name:'Raise a hiring request',exact:true}).getByRole('button',{name:'Close',exact:true}).click();
   assert.equal(await page.locator('#recruitment-nav-onboarding + button').getAttribute('id'),'recruitment-nav-exit-management');
   await page.locator('#recruitment-nav-exit-management').click();
   await page.getByRole('heading',{name:'Exit Management',exact:true,level:1}).waitFor();
   await page.getByRole('button',{name:'Submit my resignation',exact:true}).waitFor();
   assert.equal(new URL(page.url()).searchParams.get('view'),'exit-management');
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),`exit management fits ${width}px`);
   for(const id of ['search','requisitions','pipeline','offers','onboarding','candidates','resumes','email','outreach','sheets','dashboard','settings']) {
    await page.locator(`#recruitment-nav-${id}`).click();
    await page.locator(`[data-recruitment-screen="${id}"]`).waitFor();
    assert.deepEqual(await page.locator('[data-recruitment-workspace]').first().evaluate(el=>({color:getComputedStyle(el).backgroundColor,image:getComputedStyle(el).backgroundImage})),{color:'rgb(241, 244, 248)',image:'none'},`${id} uses a neutral light grey canvas`);
    assert.equal(await page.locator(`#recruitment-nav-${id}`).getAttribute('aria-current'),'page');
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),`${id} fits ${width}px`);
    const screen=page.locator(`[data-recruitment-screen="${id}"]`);
    if(id==='search') {
     const ai = screen.getByRole('button',{name:'Rank with AI',exact:true});
     const gradient = await ai.evaluate(el=>getComputedStyle(el).backgroundImage);
     if (screenshots) await page.screenshot({path:`${screenshots}/search-${width}.png`,fullPage:true});
     assert.match(gradient,/^linear-gradient\(/,`AI uses the reel blue/purple/magenta gradient: ${gradient}`);
    }
    if(id==='offers') {
     await screen.getByRole('navigation',{name:'Offer list'}).getByRole('button',{name:/Priya Shah/}).click();
     assert.equal(await screen.getByRole('button',{name:'Approve',exact:true}).count(),0);
     await screen.getByRole('button',{name:'My approvals',exact:true}).click();
     await screen.getByRole('button',{name:'Ask to revise',exact:true}).click();
     await screen.getByRole('textbox',{name:'What to revise'}).fill('Confirm the joining date');
     await page.locator('#recruitment-nav-home').click(); await page.locator('#recruitment-nav-offers').click();
     assert.equal(await screen.getByRole('textbox',{name:'What to revise'}).inputValue(),'Confirm the joining date');
    }
    if(id==='onboarding') {
     assert.equal(await page.locator('#recruitment-nav-offers + button').getAttribute('id'),'recruitment-nav-onboarding');
     const steps=screen.getByRole('list',{name:'Onboarding stages'});
     assert.equal(await steps.getByRole('button',{name:'Onboarding Tasks',exact:true}).getAttribute('aria-current'),'step');
     await steps.getByRole('button',{name:'Offered',exact:true}).click();
     await screen.getByRole('row').filter({hasText:'Dev Joshi'}).getByRole('button',{name:'Start onboarding',exact:true}).click();
     await screen.getByRole('button',{name:'Add item',exact:true}).click();
     assert.equal(await steps.getByRole('button',{name:'Onboarding Tasks',exact:true}).getAttribute('aria-current'),'step');
     await screen.getByRole('textbox',{name:'Item 1 name',exact:true}).fill('Identity proof');
     if(screenshots) await page.screenshot({path:`${screenshots}/onboarding-tasks-${width}.png`,fullPage:true});
     await screen.getByRole('button',{name:'Finalize setup',exact:true}).click();
     await screen.getByText('Still required: Identity proof.',{exact:true}).waitFor();
     assert.equal(await steps.getByRole('button',{name:'Onboarding Status',exact:true}).getAttribute('aria-current'),'step');
     assert.ok(await screen.getByRole('button',{name:'Activate employee',exact:true}).isDisabled());
     await screen.getByRole('button',{name:'Mark received',exact:true}).click();
     await screen.getByRole('button',{name:'Verify',exact:true}).click();
     await screen.getByText('1 of 1 documents verified',{exact:true}).filter({visible:true}).waitFor();
     if(screenshots) await page.screenshot({path:`${screenshots}/onboarding-status-${width}.png`,fullPage:true});
     await screen.getByRole('button',{name:'Activate employee',exact:true}).click();
     await page.getByLabel('Actual joining date', {exact:true}).fill(today);
     await page.getByRole('dialog',{name:'Activate employee?',exact:true}).getByRole('button',{name:'Confirm activation',exact:true}).click();
     await screen.getByText('Activated',{exact:true}).filter({visible:true}).first().waitFor();
     assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),`onboarding status fits ${width}px`);
     await screen.getByRole('button',{name:'Remove Dev Joshi from onboarding',exact:true}).click();
     await page.getByRole('dialog',{name:'Remove Dev Joshi from onboarding?',exact:true}).getByRole('button',{name:'Remove from onboarding',exact:true}).click();
     await screen.getByText('No candidates in this stage',{exact:true}).waitFor();
    }
    if(id==='candidates') {
     await page.getByRole('heading',{name:'Candidates',exact:true}).waitFor();
     assert.equal(await page.locator('#recruitment-nav-candidates').innerText(),'Candidates');
     assert.equal(await page.locator('#recruitment-nav-privacy').count(),0);
     assert.equal(await screen.getByRole('button',{name:'Review pending profiles'}).count(),0);
     if(width===1440) {
      await screen.getByLabel('Show archived').focus();
      await page.keyboard.press('Space');
      await screen.getByRole('button',{name:'Archived 1',exact:true}).filter({visible:true}).waitFor();
      await screen.getByRole('checkbox',{name:'Select every record on this page'}).click();
      await screen.getByRole('button',{name:'Permanently erase candidate data',exact:true}).click();
      const erase=page.getByRole('dialog',{name:'Permanently erase 2 archived profiles?'});
      await erase.getByRole('button',{name:'Cancel',exact:true}).click();
      await screen.getByRole('button',{name:'Select all 2 archived profiles'}).click();
      await erase.getByRole('textbox',{name:'Reason for erasure'}).fill('Clear archived test profiles');
      await erase.getByRole('button',{name:'Permanently erase candidate data',exact:true}).click();
      const retry=page.getByRole('dialog',{name:'Permanently erase 1 archived profile?'});
      await retry.getByRole('alert').getByText(/Some files could not be removed/).waitFor();
      await retry.getByRole('button',{name:'Finish removal',exact:true}).click();
      await screen.getByText('No archived records',{exact:true}).waitFor();
      assert.deepEqual(erasureBatches,[['archived-1','archived-2'],['archived-2']]);
      await screen.getByLabel('Show archived').focus();
      await page.keyboard.press('Space');
     }
     await screen.getByRole('button',{name:'Cards',exact:true}).click();
     const submitted={id:'submitted-card',panelName:'Aditi Rao',submittedAt:'2026-11-30T10:30:00+05:30',
      overall:4,recommendation:'proceed',ratings:{Communication:5},comments:'Clear interview feedback'};
     scheduled.scorecards=[submitted,{...submitted,id:'second-reviewer',panelName:'Vikram',overall:2,recommendation:'hold',ratings:{Communication:3},comments:null}];
     otherInterviews=[
      {...scheduled,id:'second-round',round:'Second round',at:`${today}T11:00`,scorecards:[{...submitted,id:'third-card',overall:5,recommendation:'hold'}]},
      {...scheduled,id:'final-round',round:'Final round',at:`${today}T12:00`,scorecards:[{id:'awaited',overall:null,submittedAt:null,ratings:{}}]},
      {...scheduled,id:'other-job',positionId:'other-position',positionTitle:'Other role',scorecards:[{...submitted,id:'other-card',overall:1,recommendation:'reject'}]},
     ];
     await screen.getByRole('button',{name:'Asha Rao',exact:true}).click();
     const profile=page.getByRole('dialog',{name:'Asha Rao',exact:true});
     await profile.getByText('Recruiter feedback', {exact:true}).waitFor();
     await profile.getByText('Referral · Referred by Dev Shah',{exact:true}).waitFor();
     await profile.getByText('Good candidate').waitFor();
     await profile.getByText('Job application',{exact:true}).waitFor();
     for(const unwanted of ['Imported salary notes','Information from all sources','Last contacted','Mumbai only','Job details']) {
      assert.equal(await profile.getByText(unwanted,{exact:true}).count(),0);
     }
     const feedback=profile.getByRole('region',{name:'Interview feedback'});
     await feedback.getByText('Proceed',{exact:true}).waitFor();
     await feedback.getByText('3.7 / 5',{exact:true}).waitFor();
     await feedback.getByText('3 scorecards',{exact:true}).waitFor();
     const nextRound=feedback.getByRole('button',{name:'Next scorecard round'});
     const previousRound=feedback.getByRole('button',{name:'Previous scorecard round'});
     await nextRound.click();
     await feedback.getByText('3.0 / 5',{exact:true}).waitFor();
     await feedback.getByText('View scorecard',{exact:true}).first().click();
     await feedback.getByText('Clear interview feedback').waitFor();
     await feedback.evaluate(el=>{
      el.dispatchEvent(new TouchEvent('touchstart',{bubbles:true,touches:[new Touch({identifier:1,target:el,clientX:180,clientY:40})]}));
      el.dispatchEvent(new TouchEvent('touchend',{bubbles:true,changedTouches:[new Touch({identifier:1,target:el,clientX:70,clientY:44})]}));
     });
     await feedback.getByText('5.0 / 5',{exact:true}).waitFor();
     await nextRound.click();
     await feedback.getByText('Pending feedback',{exact:true}).waitFor();
     assert.equal(await nextRound.isDisabled(),true);
     await previousRound.click();
     const ratingPosition=feedback.getByRole('combobox',{name:'Position for candidate rating'});
     await ratingPosition.selectOption('other-position');
     await feedback.getByText('1.0 / 5',{exact:true}).waitFor();
     const details=profile.getByRole('region',{name:'Candidate details',exact:true});
     assert.equal(await details.locator('dt:text-is("Current annual CTC") + dd').innerText(),'₹8 LPA');
     const skills=details.getByRole('region',{name:'Skills',exact:true});
     assert.equal(await skills.getByRole('listitem').count(),8);
     await skills.getByRole('button',{name:'View all 9 skills'}).click();
     assert.equal(await skills.getByRole('listitem').count(),9);
     const more=profile.getByRole('button',{name:'Read more about Reason for job change',exact:true});
     await more.waitFor();
     const longValue=profile.locator(`[id="${await more.getAttribute('aria-controls')}"]`);
     assert.ok(await longValue.evaluate(el=>el.scrollHeight>el.clientHeight));
     await more.click();
     const less=profile.getByRole('button',{name:'Read less about Reason for job change',exact:true});
     assert.equal(await less.getAttribute('aria-expanded'),'true');
     assert.ok(await longValue.evaluate(el=>el.scrollHeight<=el.clientHeight));
     await less.click();
     await profile.getByRole('button',{name:'View application details'}).click();
     await profile.getByText('Notice period (days)',{exact:true}).waitFor();
     assert.equal(await profile.getByRole('region',{name:'Approval & Offer',exact:true}).count(),0);
     const profileTabs=await profile.getByRole('tablist',{name:'Candidate sections'}).getByRole('tab').allTextContents();
     assert.deepEqual(profileTabs.slice(3),['Positions','Calls','Interviews','Assignments','Approval & Offer']);
     await profile.getByRole('tab',{name:'Approval & Offer',exact:true}).click();
     await profile.getByRole('region',{name:'Approval & Offer',exact:true}).getByText(/Add this candidate to a position/).waitFor();
     await profile.getByRole('tab',{name:'Calls',exact:true}).click();
     const screening=profile.getByRole('form',{name:'Recruiter screening review'});
     await screening.getByRole('button',{name:'Send job application',exact:true}).click();
     const send=page.getByRole('dialog',{name:'Send job application to Asha Rao'});
     const sendPosition=send.getByLabel('Position (the role, location and application link in the message)');
     await sendPosition.waitFor();
     assert.equal(await sendPosition.inputValue(),position.id);
     await send.getByRole('checkbox',{name:'WhatsApp',exact:true}).check();
     await send.getByRole('button',{name:'Preview',exact:true}).click();
     await send.getByLabel('Designation',{exact:true}).fill('Intern - HR');
     await send.getByText('Role: Intern - HR',{exact:true}).waitFor();
     await send.getByRole('button',{name:'Send job application',exact:true}).click();
     await send.getByText('1 sent',{exact:false}).waitFor();
     assert.deepEqual(applicationSend.applicationIds,[candidate.id]);
     assert.equal(applicationSend.whatsappTemplateId,'wa_job_opening');
     assert.equal(applicationSend.edits.fields.role,'Intern - HR');
     await page.keyboard.press('Escape');
     await send.waitFor({state:'hidden'});
     assert.ok(await profile.isVisible(),'Escape closes the send dialog and keeps the profile open');
     const moreActions=profile.getByRole('button',{name:'More actions',exact:true});
     await moreActions.click();
     await profile.locator(`[id="${await moreActions.getAttribute('aria-controls')}"]`).getByRole('button',{name:'Send job application',exact:true}).click();
     await send.waitFor();
     await page.keyboard.press('Escape');
     await send.waitFor({state:'hidden'});
     await moreActions.click();
     await profile.getByRole('button',{name:'Clear activity…',exact:true}).click();
     const clear=page.getByRole('dialog',{name:'Clear Asha Rao’s activity?',exact:true});
     const positionsToRemove=clear.getByRole('list',{name:'Positions to remove'});
     await positionsToRemove.getByText('Senior Facility Manager · Mumbai',{exact:true}).waitFor();
     await positionsToRemove.getByText('Design Manager · Pune',{exact:true}).waitFor();
     await clear.getByRole('button',{name:'Cancel',exact:true}).click();
     assert.equal(activityCleared,false);
     assert.equal(resetAttempts,0);
     await moreActions.click();
     await profile.getByRole('button',{name:'Clear activity…',exact:true}).click();
     const confirmClear=clear.getByRole('button',{name:'Clear activity and remove from positions',exact:true});
     await confirmClear.click();
     await clear.getByRole('alert').getByText(/positions changed/).waitFor();
     await positionsToRemove.getByText('Design Lead',{exact:true}).waitFor();
     assert.equal(activityCleared,false);
     await confirmClear.click();
     await clear.waitFor({state:'hidden'});
     await profile.getByRole('button',{name:'Status: New. Change status',exact:true}).waitFor();
     await profile.getByRole('tab',{name:/^Activity/}).click();
     await profile.getByText(/No history yet/).waitFor();
     await profile.getByRole('button',{name:'Close',exact:true}).click();
     await profile.waitFor({state:'detached'});
    }
    if(id==='resumes') {
     const importTab=screen.getByRole('button',{name:'Import & sources',exact:true});
     await importTab.waitFor();
     assert.equal(await page.getByRole('button',{name:'Upload resumes',exact:true}).count(),1);
     await importTab.click();
     await screen.getByRole('heading',{name:'Add resumes',exact:true}).waitFor();
     await screen.getByRole('button',{name:'Resume library',exact:true}).click();
     await screen.getByRole('button',{name:'Asha Rao',exact:true}).click();
     const profile=page.getByRole('dialog',{name:'Asha Rao',exact:true});
     await profile.getByRole('button',{name:'Send job application',exact:true}).waitFor();
     await profile.getByRole('button',{name:'Close',exact:true}).click();
     await profile.waitFor({state:'detached'});
    }
    if(id==='outreach') { await screen.getByRole('button',{name:'Choose candidates',exact:true}).click(); assert.equal(await page.locator('#recruitment-nav-search').getAttribute('aria-current'),'page'); await page.locator('#recruitment-nav-outreach').click(); }
    if(id==='sheets') { assert.equal(await screen.getByRole('button',{name:'Clear all data',exact:true}).count(),0); await screen.getByRole('button',{name:'Import a sheet',exact:true}).click(); await screen.getByRole('heading',{name:'Bring your sourcing data together'}).waitFor(); }
    if(id==='dashboard') { await screen.getByRole('button',{name:'Role health',exact:true}).click(); await screen.getByRole('region',{name:'Roles',exact:true}).waitFor(); }
    if(id==='settings') {
     const vendorUrl = new URL('/recruitment-vendor', page.url()).href;
     let copied;
     await page.exposeFunction('copyVendorLink', text => {
      if (width === 390) throw Error('Clipboard unavailable');
      copied = text;
     });
     await page.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', {value:{writeText:window.copyVendorLink}});
     });
     await screen.getByRole('button',{name:'Copy vendor login link',exact:true}).click();
     await screen.getByRole('status').filter({hasText:width === 390 ? vendorUrl : 'Portal link copied.'}).waitFor();
     if (width === 1440) assert.equal(copied, vendorUrl);
     await screen.getByRole('button',{name:'Offer letters',exact:true}).click();
     await screen.getByRole('heading',{name:'Offer letters',exact:true}).waitFor();
    }
    if(id==='requisitions') { await screen.getByRole('button',{name:/Waiting on you/}).click(); await screen.getByRole('region',{name:'Approval inbox'}).waitFor(); }
    if(id==='pipeline') {
     await screen.getByRole('region',{name:'Role brief'}).waitFor();
     if (width===1440) {
      await screen.getByRole('alert').getByText('Test pipeline failure').waitFor();
      await screen.getByRole('button',{name:'Retry pipeline'}).click();
     }
     await screen.getByRole('button',{name:'Configure',exact:true}).click();
     const editor=page.getByRole('dialog',{name:'Configure pipeline'});
     await editor.getByRole('button',{name:'Disconnect Interview',exact:true}).click();
     const grip=editor.getByRole('button',{name:'Move Interview (arrow keys)',exact:true});
     await grip.focus();
     await grip.press('ArrowDown');
     const sourcePort=editor.getByRole('button',{name:'Connect from Screening',exact:true});
     const destination=editor.getByRole('button',{name:'Connect to Interview',exact:true});
     await sourcePort.click();
     await destination.click();
     await editor.getByRole('button',{name:'Disconnect Interview',exact:true}).waitFor();
     if(width===1440){
      await editor.getByRole('button',{name:'Disconnect Interview',exact:true}).click();
      await sourcePort.dragTo(destination);
      await editor.getByRole('button',{name:'Disconnect Interview',exact:true}).waitFor();
     }
     await editor.getByRole('button',{name:'Cancel',exact:true}).click();
     assert.equal(await screen.getByRole('button',{name:'Add candidates'}).count(),0);
     await screen.getByRole('button',{name:'Search the database for this JD'}).waitFor();
     await screen.getByRole('button',{name:'CTC calculator'}).click();
     const calculator=page.getByRole('dialog',{name:'CTC calculator'});
     await calculator.getByLabel('Target amount', {exact:false}).fill('750000');
     await calculator.getByRole('button',{name:'Close'}).click();
     await screen.getByText('1 candidate needs a follow-up').click();
     if (width===1440) {
      await page.setViewportSize({width,height:1200});
      const source=screen.getByRole('group',{name:'Screening',exact:true});
      const target=screen.getByRole('group',{name:'Interview',exact:true});
      const card={name:'Move Asha Rao'};
      const dragFromName=async (origin,destination)=>{
       const name=origin.getByRole('button',{name:'Asha Rao',exact:true});
       await name.scrollIntoViewIfNeeded();
       await destination.scrollIntoViewIfNeeded();
       const from=await name.boundingBox();
       const to=await destination.boundingBox();
       await page.mouse.move(from.x+from.width/2,from.y+from.height/2);
       await page.mouse.down();
       await page.mouse.move(to.x+to.width/2,to.y+to.height/2,{steps:12});
       await page.mouse.up();
      };
      const drop=async accepted=>{
       await dragFromName(source,target);
       try {
        await target.getByRole('listitem',card).waitFor({timeout:3000});
        assert.deepEqual(pendingDrop.move,{orgId:'test-org',stage:'interview',expectedStage:'screening'});
       } finally { pendingDrop?.resolve(accepted); }
      };
      await Promise.all([page.waitForResponse(r=>r.url().includes('/members?') && r.ok()), drop(false)]);
      const reads=pipelineReads;
      await source.getByRole('listitem',card).waitFor();
      await drop(true);
      await page.getByText('Asha Rao → Interview',{exact:true}).waitFor();
      await screen.getByLabel('Position',{exact:true}).locator('xpath=self::*[not(@disabled)]').waitFor();
      await target.getByRole('listitem',card).waitFor();
      assert.equal(pipelineReads,reads,'a successful move does not reload the board');
      const lastDrop=pendingDrop;
      await Promise.all([
       page.waitForResponse(response=>response.url().includes('/members?') && response.ok()),
       page.getByText('Approval Granted updates when a reviewer approves the request from Approval & Offer.',{exact:true}).waitFor(),
       dragFromName(target,screen.getByRole('group',{name:'Approval Granted',exact:true})),
      ]);
      assert.equal(pendingDrop,lastDrop);
      member.stage='pending_approval';
      await page.getByRole('button',{name:'Refresh this tab'}).click();
      await screen.getByRole('group',{name:'Pending Approval',exact:true}).getByRole('listitem',card).waitFor();
      member.stage='approval_granted';
      await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
      await screen.getByRole('group',{name:'Approval Granted',exact:true}).getByRole('listitem',card).waitFor();
      await screen.getByRole('button',{name:/^table$/i}).click();
      const refreshed=page.waitForResponse(response=>response.url().includes('/members?') && response.ok());
      await page.getByRole('button',{name:'Refresh this tab'}).click();
      await refreshed;
      assert.equal(await screen.getByRole('button',{name:/^table$/i}).getAttribute('aria-pressed'),'true');
      assert.equal(summaryReads,0,'refreshing Pipeline leaves the other tabs alone');
     }
     await screen.getByRole('button',{name:'Asha Rao',exact:true}).last().click();
     const profile=page.getByRole('dialog',{name:'Asha Rao',exact:true});
     await profile.getByRole('button',{name:'CTC calculator'}).click();
     const profileTarget=calculator.getByLabel('Target amount',{exact:false});
     assert.equal(await profileTarget.inputValue(),'');
     await profileTarget.fill('840000');
     await calculator.getByRole('button',{name:'Close'}).click();
     await profile.getByRole('button',{name:'CTC calculator'}).click();
     assert.equal(await profileTarget.inputValue(),'840000');
     await calculator.getByRole('button',{name:'Close'}).click();
     await profile.getByText('Job application',{exact:true}).waitFor();
     const ratings=profile.getByRole('region',{name:'Interview feedback'});
     await ratings.getByText('Pending feedback',{exact:true}).waitFor();
     const fit=profile.getByRole('region',{name:`Job fit for ${position.title}`});
     await fit.getByText('Verify in résumé',{exact:true}).waitFor();
     await fit.getByText('₹50,000–₹60,000/month',{exact:true}).waitFor();
     await fit.getByText('₹65,000/month',{exact:true}).waitFor();
     assert.equal(await fit.getByText(/wants|check in the resume/i).count(),0);
     assert.equal(await fit.getByText('2 of 4 checked requirements met',{exact:true}).count(),1);
     assert.ok(await ratings.evaluate(el=>el.previousElementSibling?.querySelector('h3')?.textContent==='Hiring process'));
     await profile.getByRole('button',{name:'Close',exact:true}).click();
     await profile.waitFor({state:'detached'});
     async function openNew(name,copy){
      await screen.getByRole('button',{name:'New workflow',exact:true}).click();
      const dialog=page.getByRole('dialog',{name:'New workflow',exact:true});
      await dialog.getByLabel('Workflow name').fill(name);
      if(copy)await dialog.getByRole('radio',{name:/Copy current workflow/}).check();
      await dialog.getByRole('button',{name:'Open canvas'}).click();
     }
     await openNew('Field hiring',false);
     await editor.getByRole('button',{name:'Add next stage from Screening',exact:true}).click();
     await editor.getByLabel('New stage name').fill('Work sample');
     await editor.getByRole('button',{name:'Create and connect'}).click();
     await editor.getByRole('button',{name:'Stage actions for Work sample',exact:true}).click();
     await editor.getByRole('button',{name:'Rename stage',exact:true}).click();
     await editor.getByLabel('Stage name',{exact:true}).fill('Assignment');
     await editor.getByRole('button',{name:'Save name'}).click();
     await editor.getByRole('button',{name:'Stage actions for Assignment',exact:true}).click();
     await editor.getByRole('button',{name:'Delete stage',exact:true}).click();
     assert.equal(await editor.getByRole('button',{name:'Stage actions for Assignment'}).count(),0);
     await editor.getByRole('button',{name:'Undo',exact:true}).click();
     await editor.getByRole('button',{name:'Stage actions for Assignment',exact:true}).waitFor();
     await editor.getByRole('button',{name:'Stage actions for Screening',exact:true}).click();
     await editor.getByRole('button',{name:'Close stage tools'}).click();
     await editor.getByText('Activities and completion rules',{exact:true}).click();
     await editor.getByRole('button',{name:'Add activity'}).click();
     await editor.getByLabel('Activity name',{exact:true}).fill('Phone review');
     await editor.getByRole('button',{name:'Add activity'}).click();
     await editor.getByLabel('Activity name',{exact:true}).last().fill('Interview review');
     await editor.getByLabel('Pass any one activity').check();
     await editor.getByRole('button',{name:'Stage actions for Screening',exact:true}).click();
     await editor.getByRole('button',{name:'Preview from here',exact:true}).click();
     await editor.getByText('Next stages from Screening',{exact:true}).waitFor();
     assert.equal(await editor.getByRole('button',{name:'Assignment',exact:true}).isDisabled(),true);
     await editor.getByLabel('Phone review passed').check();
     await editor.getByRole('button',{name:'Assignment',exact:true}).click();
     await editor.getByText('Next stages from Assignment',{exact:true}).waitFor();
     await editor.getByRole('button',{name:'Back to editing'}).click();
     await editor.getByRole('button',{name:'Save for position'}).click();
     await screen.getByLabel('Position workflow').getByRole('option',{name:'Field hiring · v1'}).waitFor({state:'attached'});
     await openNew('Field hiring copy',true);
     await editor.getByRole('button',{name:'Stage actions for Assignment',exact:true}).waitFor();
     await editor.getByRole('button',{name:'Save for position'}).click();
     await screen.getByLabel('Position workflow').getByRole('option',{name:'Field hiring copy · v1'}).waitFor({state:'attached'});
     assert.deepEqual(workflows[0].steps,workflows[1].steps);
     await openNew('Standard again',false);
     assert.equal(await editor.getByRole('button',{name:'Stage actions for Assignment',exact:true}).count(),0);
     await editor.getByRole('button',{name:'Cancel',exact:true}).click();

    }
    if (screenshots) await page.screenshot({path:`${screenshots}/${id}-${width}.png`,fullPage:true});
   }
   await page.getByRole('button',{name:'Switch to dark theme'}).click();
   assert.ok(await page.locator('html').evaluate(el=>el.classList.contains('dark')));
   assert.equal(await page.locator('[data-recruitment-workspace]').first().evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(23, 23, 23)');
   assert.deepEqual(await page.evaluate(()=>[localStorage.getItem('theme'),localStorage.getItem('recruitment-theme')]),[null,'dark']);
   if(width===1440){
    await page.evaluate(()=>history.replaceState(null,'','/test-org/hr-tickets?tab=tasks'));
    await page.getByRole('heading',{name:'HR Helpdesk'}).waitFor();
    assert.equal(await page.locator('html').evaluate(el=>el.classList.contains('dark')),false);
    await page.evaluate(()=>localStorage.setItem('theme','dark'));
    await page.reload();
    await page.getByRole('heading',{name:'HR Helpdesk'}).waitFor();
    assert.equal(await page.locator('html').evaluate(el=>el.classList.contains('dark')),false,'HR stays light with an old app-wide dark setting');
    await page.evaluate(()=>history.replaceState(null,'','/test-org/recruitment'));
    await page.getByRole('button',{name:'Switch to dark theme',pressed:true}).waitFor();
    assert.ok(await page.locator('html').evaluate(el=>el.classList.contains('dark')));
   }
   await page.getByRole('button',{name:'Switch to light theme'}).click();
   assert.equal(await page.locator('html').evaluate(el=>el.classList.contains('dark')),false);
   assert.equal(await page.getByRole('link',{name:'Autopilot',exact:true}).getAttribute('href'),'/test-org/hr-tickets');
   const zoom=width===1440?0.8:1;
   const applyZoom=zoom=>{
    const apply=()=>{
     document.documentElement.dataset.appZoom=String(zoom);
     document.documentElement.style.setProperty('--app-zoom',String(zoom));
     document.documentElement.style.zoom=String(zoom);
    };
    if(document.documentElement) apply();
    else document.addEventListener('DOMContentLoaded',apply,{once:true});
   };
   await page.evaluate(applyZoom,zoom);
   await page.addInitScript(applyZoom,zoom);
   const echo=page.getByRole('button',{name:'Talk to ECHO',exact:true});
   await echo.waitFor();
   const start=await echo.boundingBox();
   const x=start.x+start.width/2, y=start.y+start.height/2;
   if(width===390) {
    const cdp=await page.context().newCDPSession(page);
    await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y}]});
    await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:width/2,y:50}]});
    await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
   } else {
    await page.mouse.move(x,y);
    await page.mouse.down();
    await page.mouse.move(width/2,50,{steps:12});
    await page.mouse.up();
   }
   assert.equal(Math.round((await echo.boundingBox()).y),20*zoom);
   await echo.press('ArrowLeft');
   await echo.press('Shift+ArrowDown');
   assert.deepEqual(await page.evaluate(()=>JSON.parse(localStorage.getItem('echo:test-org:user')).dock),{edge:'left',offset:0.6});
   await page.reload();
   await echo.waitFor();
   assert.equal(Math.round((await echo.boundingBox()).x),20*zoom);
   assert.deepEqual(errors,[]);
   if(width===1440){await page.goto(`http://127.0.0.1:${server.address().port}/test-org/hiring-requests`);await page.waitForURL('**/test-org/recruitment?view=requisitions');}
   if(width===390) {
    exitOnly=true;
    await page.goto(`http://127.0.0.1:${server.address().port}/test-org/recruitment?view=exit-management&exitTab=tasks&exitCase=exit-1`);
    await page.getByRole('heading',{name:'Dev Joshi',exact:true}).waitFor();
    assert.equal(await page.locator('#recruitment-nav-onboarding').count(),0);
    assert.equal(await page.getByRole('button',{name:'Initiate exit',exact:true}).count(),0);
   }
   await page.close();
  }
 } finally {await browser?.close(); await new Promise(done=>server.close(done));}
});
