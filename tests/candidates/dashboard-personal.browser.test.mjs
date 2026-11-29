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

test('My work defaults correctly, team names stay separate, live refresh survives AI failure, and scorecards open directly',{timeout:120000},async()=>{
  const root=process.cwd();
  const bundle=await build({stdin:{contents:`import React from 'react';import {createRoot} from 'react-dom/client';import Hub from './frontend/components/recruitment/workspace/RecruitmentHub';createRoot(document.getElementById('root')).render(<Hub orgId="test-org" firstName="Sanil" tab="overview" setTab={()=>{}} onOpen={()=>{}}/>);`,loader:'tsx',resolveDir:root},bundle:true,write:false,format:'iife',platform:'browser',tsconfig:resolve('tsconfig.json'),define:{'process.env.NODE_ENV':'"development"','process.env':'{}'},plugins:[{name:'test-host',setup(b){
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
      let status='scheduled',failAI=false,reads=0,opened,mismatch=true;
      const at=new Date(Date.now()+30*60_000).toISOString();
      const own={id:'own',candidateName:'My Future',round:'Technical',positionTitle:'Engineer',at,mode:'online',status,panel:['Sanil']};
      const completed={...own,id:'done',candidateName:'My Completed',status:'done',at:new Date(Date.now()-60*60_000).toISOString()};
      const teammate={...own,id:'team',candidateName:'Other Candidate',panel:['Harsh']};
      const ownCard={id:'card-one',canOpen:true,interviewId:'done',candidateName:'My Completed',panelName:'Sanil',round:'Technical',at:completed.at};
      const otherCard={...ownCard,id:'card-two',canOpen:false,candidateName:'Other Candidate',panelName:'Harsh'};
      await page.route('**/api/**',async route=>{
        const path=new URL(route.request().url()).pathname;
        if(path==='/api/candidates/dashboard'){
          reads++;const work={interviews:[{...own,status},completed],scorecardsPending:[ownCard],waiting:[],offersAwaiting:[]};
          return route.fulfill({json:{activeCandidates:3,interviewWeek:[],today:{...work,interviews:[...work.interviews,teammate],scorecardsPending:[ownCard,otherCard]},myWork:work,myRoleIds:[],myInterviewWeek:[],roles:[],funnel:[],sources:[]}});
        }
        if(path==='/api/candidates/dashboard/briefing'&&mismatch){mismatch=false;return route.fulfill({json:{text:'Stale briefing should not appear.',snapshot:'stale'}});}
        if(path==='/api/candidates/dashboard/briefing')return route.fulfill(failAI?{status:503,json:{error:'Model unavailable'}}:{json:{text:route.request().postDataJSON().scope==='mine'?`AI personal briefing: ${status==='done'?0:1} remaining.`:'AI team briefing.'}});
        if(path==='/api/candidates/scorecards/open'){opened=route.request().postDataJSON();return route.fulfill({json:{url:'/scorecard-test'}});}
        if(path==='/api/recruitment/requisitions')return route.fulfill({json:{requisitions:[],access:{userId:'me',approverLevels:[]}}});
        if(path==='/api/candidates')return route.fulfill({json:{records:[],total:0}});
        return route.fulfill({status:404,json:{error:'Unexpected test call'}});
      });
      await page.goto(`http://127.0.0.1:${server.address().port}/recruitment`);
      await page.getByText('AI personal briefing: 1 remaining.',{exact:false}).waitFor();
      assert.ok(reads>=2,'mismatched AI snapshot is discarded and current data is refreshed');
      assert.equal(await page.getByText('Stale briefing should not appear.',{exact:true}).count(),0);
      assert.equal(await page.getByRole('button',{name:'My work',exact:true}).getAttribute('aria-pressed'),'true');
      const lineup=page.getByRole('region',{name:"Today's line-up"});
      assert.equal(await lineup.getByText('Other Candidate',{exact:true}).count(),0);
      await page.getByRole('button',{name:'Open scorecard for My Completed'}).waitFor();
      await page.getByRole('button',{name:'Team activity',exact:true}).click();
      await lineup.getByText('Other Candidate',{exact:true}).waitFor();await lineup.getByText(/Interviewer: Harsh/).waitFor();
      assert.equal(await page.getByRole('button',{name:'Open scorecard for Other Candidate'}).count(),0);
      await page.getByRole('button',{name:'My work',exact:true}).click();
      status='done';failAI=true;const before=reads;await page.evaluate(()=>dispatchEvent(new Event('focus')));
      await page.getByText('AI briefing unavailable. Current work is shown below.',{exact:true}).waitFor();
      assert.ok(reads>before);await lineup.getByText('0 remaining · 2 completed',{exact:true}).waitFor();
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),`Fits ${width}px`);
      await page.getByRole('button',{name:'Open scorecard for My Completed'}).click();
      await page.getByRole('heading',{name:'Scorecard for My Completed'}).waitFor();assert.equal(opened.scorecardId,'card-one');
      assert.deepEqual(errors,[]);await page.close();
    }
  }finally{await browser?.close();await new Promise(done=>server.close(done));}
});
