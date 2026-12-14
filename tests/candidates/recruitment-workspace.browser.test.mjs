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

test('recruitment navigation, layouts, theme and responsive error states', { timeout: 180000 }, async () => {
 const root = process.cwd();
 const bundle = await build({
  stdin: { contents: `import React from 'react'; import {createRoot} from 'react-dom/client'; import {usePathname} from 'next/navigation';
   import Workspace from './frontend/components/recruitment/workspace/RecruitmentWorkspace';
   import {ThemeProvider} from './frontend/context/ThemeContext';
   import LegacyRequests from './app/(dashboard)/[orgId]/hiring-requests/page';
   import HrTickets from './app/(dashboard)/[orgId]/hr-tickets/page';
   const params=Promise.resolve({orgId:'test-org'});
   function App() {
    const path=usePathname();
    if(path.endsWith('/hiring-requests')) return <LegacyRequests/>;
    if(path.endsWith('/hr-tickets')) return <HrTickets params={params}/>;
    return <Workspace orgId="test-org"/>;
   }
   createRoot(document.getElementById('root')).render(<ThemeProvider><App/></ThemeProvider>);`, loader:'tsx', resolveDir:root },
  bundle:true, write:false, format:'iife', platform:'browser', tsconfig:resolve('tsconfig.json'), define:{'process.env.NODE_ENV':'"development"','process.env':'{}'},
  plugins:[{name:'test-host', setup(b){
   b.onResolve({filter:/^(next\/navigation|next\/link|.*\/context\/AuthContext|.*\/layout\/DashboardSidebar|.*\/hr\/HRTicketsContent)$/}, args=>({path:args.path,namespace:'host'}));
   b.onLoad({filter:/.*/,namespace:'host'}, args=>({loader:'jsx',resolveDir:root,contents:
    args.path.includes('AuthContext') ? `export const useAuth=()=>({user:{id:'user',email:'recruiter@example.com',user_metadata:{full_name:'Aditi Rao',role:'hr'}},membership:{},loading:false});` :
    args.path.includes('DashboardSidebar') ? `export const HR_SIDEBAR_ROLES=['hr']; export const EXIT_MANAGEMENT_SIDEBAR_ROLES=['manager_executive'];` :
    args.path.includes('HRTicketsContent') ? `import React from 'react'; export default function Tickets(){return <h1>HR Helpdesk</h1>;}` :
    args.path==='next/link' ? `import React from 'react'; export default function Link(p){return <a {...p}/>}` :
    `import {useSyncExternalStore} from 'react'; const sub=f=>{addEventListener('popstate',f);return()=>removeEventListener('popstate',f)}; const replace=history.replaceState.bind(history); history.replaceState=(...args)=>{replace(...args);dispatchEvent(new PopStateEvent('popstate'))}; const router={replace(url){history.replaceState(null,'',url)},push(url){this.replace(url)}}; export const useRouter=()=>router; export const usePathname=()=>useSyncExternalStore(sub,()=>location.pathname); export const useSearchParams=()=>new URLSearchParams(useSyncExternalStore(sub,()=>location.search)); export const useParams=()=>({orgId:'test-org'});` }));
  }}]
 });
 const css=(await postcss([tailwind()]).process((await readFile('app/globals.css','utf8')).replace('@import "tailwindcss";', '@import "tailwindcss" source(none);\n@source "../frontend/components";'),{from:resolve('app/globals.css')})).css;
 const manrope=await readFile('public/fonts/manrope/Manrope-Variable.ttf');
 const server=createServer((req,res)=>{
  if(req.url==='/fonts/manrope/Manrope-Variable.ttf') { res.setHeader('content-type','font/ttf');res.end(manrope);return; }
  res.setHeader('content-type','text/html');res.end(`<style>${css}</style><div id="root"></div><script>${bundle.outputFiles[0].text.replace(/<\/script/gi,'<\\/script')}</script>`);
 });
 await new Promise(done=>server.listen(0,'127.0.0.1',done));
 let browser;
 try {
  browser=await chromium.launch({headless:true,executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || ['C:/Program Files/Google/Chrome/Application/chrome.exe','/usr/bin/chromium'].find(existsSync)});
  const screenshots = process.env.RECRUITMENT_SCREENSHOTS;
  if (screenshots) await mkdir(screenshots,{recursive:true});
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
    if(url.includes('/recruitment/access?')) {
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
     if (!accepted) return route.fulfill({status:400,json:{error:'Test move rejected'}});
     member.stage=move.stage;
     body={member:{...member,screeningNoteMissing:true},notification:null,screening:null};
    }
    else if(url.includes('/stages?')) body={stages,changes:[],counts:{}};
    else if(url.includes('/resumes/summary?')) { summaryReads++; body={total:0,totalBytes:0,devices:[],linked:0,unlinked:0,textPending:0,scanPending:0,extractPending:0,unreadable:0,rejected:0,other:0}; }
    else if(url.includes('/resumes?')) body={files:[{id:'resume-1',fileName:'asha.pdf',fileSize:1024,candidateId:candidate.candidateId,
     candidateName:candidate.fullName,textStatus:'ready',sourceKind:'own',createdAt:'2026-11-30'}],total:1,page:1,pageSize:20};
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
    else if(url.includes('/screening?')) body={questions:[],views:[{positionId:position.id,positionTitle:position.title,review:null,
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
      if(action.action==='activate') hire.activated_at=today;
      hire.revision++;
      body={row:hire};
     } else body={rows:hireRemoved?[]:[hire],canActivate:true,today};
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
    else if(url.includes('/requisitions?')) body={requisitions:[{id:'request-1',requisitionNo:'REQ-001',status:'submitted',currentLevel:'hr_head',currentApproverName:'Aditi Rao',roleTitle:'Facility Executive',department:'Operations',location:'Mumbai',positions:2,ageDays:3,budgetMinCtc:400000,budgetMaxCtc:600000,submittedAt:'2026-11-23',requiredSkills:[]}],access:{configured:true,userId:'user',approverLevels:['hr_head'],seesAll:true,canRaise:true},departments:['Operations']};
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
   await page.getByRole('button',{name:'Hiring request',exact:true}).click();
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
   await page.getByRole('button',{name:'Initiate exit',exact:true}).waitFor();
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
     assert.equal(await steps.getByRole('button',{name:'Offered',exact:true}).getAttribute('aria-current'),'step');
     await screen.getByRole('button',{name:'Start onboarding',exact:true}).click();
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
    if(id==='settings') { await screen.getByRole('button',{name:'Offer letters',exact:true}).click(); await screen.getByRole('heading',{name:'Offer letters',exact:true}).waitFor(); }
    if(id==='requisitions') { await screen.getByRole('button',{name:/Waiting for your decision/}).click(); await screen.getByRole('region',{name:'Approval inbox'}).waitFor(); }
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
      const reads=pipelineReads;
      await drop(false);
      await source.getByRole('listitem',card).waitFor();
      await drop(true);
      await page.getByText('Asha Rao moved to Interview. Screening note hasn’t been saved.',{exact:true}).waitFor();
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
