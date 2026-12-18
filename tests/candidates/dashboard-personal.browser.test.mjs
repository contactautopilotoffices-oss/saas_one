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

test('My work defaults correctly, team names stay separate, live refresh works, and scorecards open directly',{timeout:120000},async()=>{
  const root=process.cwd();
  const bundle=await build({stdin:{contents:`import React from 'react';import {createRoot} from 'react-dom/client';import Hub from './frontend/components/recruitment/workspace/RecruitmentHub';createRoot(document.getElementById('root')).render(<Hub orgId="test-org" tab={location.search?"interviews":"overview"} setTab={()=>{}} onOpen={()=>{}}/>);`,loader:'tsx',resolveDir:root},bundle:true,write:false,format:'iife',platform:'browser',tsconfig:resolve('tsconfig.json'),define:{'process.env.NODE_ENV':'"development"','process.env':'{}'},plugins:[{name:'test-host',setup(b){
    b.onResolve({filter:/^(next\/navigation|next\/link|.*\/context\/AuthContext)$/},args=>({path:args.path,namespace:'host'}));
    b.onLoad({filter:/.*/,namespace:'host'},args=>({loader:'jsx',resolveDir:root,contents:args.path.includes('AuthContext')?`export const useAuth=()=>({user:{id:'me',email:'sanil@example.test'},membership:{},loading:false});`:args.path==='next/link'?`import React from 'react';export default function Link(p){return <a {...p}/>}`:`export const useRouter=()=>({push(){},replace(){}});export const usePathname=()=>'/recruitment';export const useSearchParams=()=>new URLSearchParams();export const useParams=()=>({orgId:'test-org'});`}));
  }}]});
  const css=(await postcss([tailwind()]).process((await readFile('app/globals.css','utf8')).replace('@import "tailwindcss";','@import "tailwindcss" source(none);\n@source "../frontend/components/recruitment";\n@source "../frontend/components/candidates";'),{from:resolve('app/globals.css')})).css;
  const server=createServer((req,res)=>{res.setHeader('content-type','text/html');if(req.url.startsWith('/scorecard-test'))return res.end('<h1>Scorecard for My Completed</h1><form><label>Overall rating<input name="overall"/></label><button>Submit my scorecard</button></form>');res.end(`<style>${css}</style><div id="root"></div><script>${bundle.outputFiles[0].text.replace(/<\/script/gi,'<\\/script')}</script>`);});
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  let browser;
  try{
    browser=await chromium.launch({headless:true,executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE||['C:/Program Files/Google/Chrome/Application/chrome.exe','/usr/bin/chromium'].find(existsSync)});
    for(const width of [1440,390]){
      const page=await browser.newPage({viewport:{width,height:1100},reducedMotion:'reduce'});page.setDefaultTimeout(10000);
      const errors=[];page.on('pageerror',e=>errors.push(e.message));
      let dismissed=false,status='scheduled',reads=0,opened,briefingCalls=0;
      const at=new Date(Date.now()+30*60_000).toISOString();
      const own={id:'own',candidateName:'My Future',round:'Technical',positionTitle:'Engineer',at,mode:'online',status,panel:['Sanil']};
      const completed={...own,id:'done',candidateName:'My Completed',status:'done',at:new Date(Date.now()-60*60_000).toISOString()};
      const teammate={...own,id:'team',candidateName:'Other Candidate',panel:['Harsh']};
      const ownCard={id:'card-one',canOpen:true,interviewId:'done',candidateName:'My Completed',panelName:'Sanil',round:'Technical',at:completed.at};
      const otherCard={...ownCard,id:'card-two',canOpen:false,candidateName:'Other Candidate',panelName:'Harsh'};
      const extraCards=Array.from({length:9},(_,i)=>({...otherCard,id:`team-card-${i}`,candidateName:`Pending candidate ${i+1}`}));
      const emails=Array.from({length:9},(_,i)=>({id:`mail-${i+1}`,subject:`Email ${i+1}`,summary:'Review the details in this email before replying.',priority:'important',ownerName:i===0?'Sanil':'Harsh',profiles:0}));
      await page.route('**/api/**',async route=>{
        const path=new URL(route.request().url()).pathname;
        if(path==='/api/candidates/interviews')return route.fulfill({json:{interviews:[]}});
        if(path==='/api/candidates/dashboard'){
          if(route.request().method()==='PATCH'){
            const change=route.request().postDataJSON();
            assert.equal(change.scorecardId,ownCard.id);
            dismissed=change.dismissed;
            return route.fulfill({json:{ok:true}});
          }
          reads++;const work={interviews:[{...own,status},completed],scorecardsPending:dismissed?[]:[ownCard],scorecardsDismissed:dismissed?[ownCard]:[],waiting:[],offersAwaiting:[],emails:emails.slice(0,1)};
          return route.fulfill({json:{activeCandidates:3,interviewWeek:[],today:{...work,interviews:[...work.interviews,teammate],scorecardsPending:[...work.scorecardsPending,otherCard,...extraCards],emails},myWork:work,myRoleIds:[],myInterviewWeek:[],roles:[],funnel:[],sources:[]}});
        }
        if(path==='/api/candidates/dashboard/briefing'){briefingCalls++;return route.fulfill({status:404,json:{error:'The Hub no longer asks for a briefing'}});}
        if(path==='/api/candidates/scorecards/open'){opened=route.request().postDataJSON();return route.fulfill({json:{url:'/scorecard-test'}});}
        if(path==='/api/recruitment/requisitions')return route.fulfill({json:{requisitions:[],access:{userId:'me',approverLevels:[]}}});
        if(path==='/api/candidates')return route.fulfill({json:{records:[],total:0}});
        return route.fulfill({status:404,json:{error:'Unexpected test call'}});
      });
      await page.goto(`http://127.0.0.1:${server.address().port}/recruitment`);
      // Owner 2026-11-30: the daily briefing moved to ECHO's strip (echo-assistant.browser.test.mjs); the Hub asks for none.
      await page.getByRole('button',{name:'My work',exact:true}).waitFor();
      assert.equal(briefingCalls,0);assert.equal(await page.getByRole('region',{name:'Daily briefing'}).count(),0);
      assert.equal(await page.getByRole('button',{name:'My work',exact:true}).getAttribute('aria-pressed'),'true');
      const lineup=page.getByRole('region',{name:"Today's line-up"});
      const emailPanel=page.getByRole('region',{name:'Important recruitment emails'});
      const emailList=emailPanel.getByRole('group',{name:'Email alerts'});
      await emailPanel.getByRole('heading',{name:'Emails needing attention · 1'}).waitFor();
      const panelHeight=await emailPanel.evaluate(el=>el.offsetHeight);
      assert.equal(await lineup.getByText('Other Candidate',{exact:true}).count(),0);
      await page.getByRole('button',{name:'Open scorecard for My Completed'}).waitFor();
      await page.getByRole('button',{name:'Team activity',exact:true}).click();
      await emailPanel.getByRole('heading',{name:'Emails needing attention · 9'}).waitFor();
      assert.equal(await emailPanel.evaluate(el=>el.offsetHeight),panelHeight);
      assert.equal(await emailList.getByRole('link').count(),9);
      assert.ok(await emailList.evaluate(el=>el.scrollHeight>el.clientHeight));
      await emailList.focus();
      await page.keyboard.press('End');
      await page.waitForFunction(el=>el.scrollTop+el.clientHeight>=el.scrollHeight-1,await emailList.elementHandle());
      assert.equal(await emailList.getByRole('link',{name:/Email 9/}).getAttribute('href'),'?view=email&mailId=mail-9');
      const justIn=page.getByRole('region',{name:'Just in',exact:true});
      await justIn.getByRole('heading',{name:'11 scorecards pending'}).waitFor();
      const scorecardList=justIn.getByRole('region',{name:'Pending scorecards and offers'});
      assert.ok(await scorecardList.evaluate(el=>el.scrollHeight>el.clientHeight));
      await scorecardList.focus();
      await page.keyboard.press('End');
      await page.waitForFunction(el=>el.scrollTop+el.clientHeight>=el.scrollHeight-1,await scorecardList.elementHandle());
      assert.equal(await justIn.getByRole('heading',{name:'Just in',exact:true}).isVisible(),true);
      await lineup.getByText('Other Candidate',{exact:true}).waitFor();await lineup.getByText(/Interviewer: Harsh/).waitFor();
      assert.equal(await page.getByRole('button',{name:'Open scorecard for Other Candidate'}).count(),0);
      await page.getByRole('button',{name:'My work',exact:true}).click();
      status='done';const before=reads;await page.evaluate(()=>dispatchEvent(new Event('focus')));
      await lineup.getByText('0 remaining · 2 completed',{exact:true}).waitFor();assert.ok(reads>before);
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),`Fits ${width}px`);
      await page.getByRole('button',{name:'Open scorecard for My Completed'}).click();
      await page.getByRole('heading',{name:'Scorecard for My Completed'}).waitFor();assert.equal(opened.scorecardId,'card-one');
      await page.goto('http://127.0.0.1:'+server.address().port+'/recruitment?interviews');
      const overdue=page.getByRole('region',{name:'Scorecards overdue'});
      await page.getByRole('button',{name:'Team activity',exact:true}).click();
      const list=overdue.getByRole('group',{name:'Scorecard list'});
      await list.waitFor();
      assert.ok(await list.evaluate(el=>el.scrollHeight>el.clientHeight));
      assert.equal(await list.getByRole('button',{name:/Dismiss scorecard/}).count(),1);
      await list.getByRole('button',{name:'Dismiss scorecard for My Completed'}).click();
      await overdue.getByText('Show dismissed (1)').waitFor();
      await page.reload();
      await overdue.getByText('Show dismissed (1)').click();
      await overdue.getByRole('button',{name:'Restore scorecard for My Completed'}).click();
      await overdue.getByRole('button',{name:'Open scorecard for My Completed'}).waitFor();
      assert.equal(await overdue.getByText(/Show dismissed/).count(),0);
      assert.deepEqual(errors,[]);await page.close();
    }
  }finally{await browser?.close();await new Promise(done=>server.close(done));}
});
