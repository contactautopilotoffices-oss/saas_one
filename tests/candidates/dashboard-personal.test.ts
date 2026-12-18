import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {it} from 'node:test';
import {freshDb} from './db-stub';
import {pgliteSupabase} from './pglite-supabase';
import {createRecord,deleteRecord} from '../../backend/lib/candidates/records';
import {createPosition,addMembers} from '../../backend/lib/candidates/positions';
import {fileInterview,openOwnScorecard,submitScorecard,type FlowDeps} from '../../backend/lib/candidates/hiring';
import {recruitmentDashboard,setScorecardDismissed,interviewsBetween} from '../../backend/lib/candidates/recruitment-dashboard';
import {dashboardBrief} from '../../backend/lib/candidates/dashboard-brief';
import type {JsonCaller} from '../../backend/lib/candidates/models';
import {SCORECARD_SKILLS} from '../../backend/lib/candidates/types';
import {AI_JOBS} from '../../task-manager/ai/aiCatalog';

const org='10000000-0000-4000-8000-000000000001',me='20000000-0000-4000-8000-000000000001',other='20000000-0000-4000-8000-000000000002';
const now=new Date('2026-11-30T07:00:00Z');
async function fixture(){
  const db=await freshDb();
  await db.query('insert into organizations(id) values($1)',[org]);
  for(const [id,name] of [[me,'Sanil'],[other,'Harsh']]){await db.query('insert into auth.users(id) values($1)',[id]);await db.query('insert into users(id,full_name,email) values($1,$2,$3)',[id,name,`${name}@example.test`]);}
  const client=pgliteSupabase(db),by={id:me,name:'Sanil'},viewer={userId:me,roles:{isMasterAdmin:false,orgRoles:['hr']}};
  const position=await createPosition(client,org,by,{title:'Engineer'});
  const book=async(name:string,panelId:string,at:string,status='scheduled')=>{
    const {record}=await createRecord(client,org,me,{fullName:name,email:`${name.toLowerCase().replaceAll(' ','')}@example.test`});
    await addMembers(client,org,by,position.id,[record.id]);
    const id=randomUUID(),cards=await fileInterview(client,org,by,{id,candidateId:record.candidateId,applicationId:record.id,positionId:position.id,round:'Technical',atLocal:at,mode:'in_person',venue:'Office',interviewers:[{id:panelId,name:panelId===me?'Sanil':'Harsh'}],joinPath:null});
    if(status!=='scheduled')await db.query('update recruitment_interviews set status=$1 where id=$2',[status,id]);
    return {id,card:cards.get(panelId)!,record};
  };
  return {db,client,viewer,book};
}

it('separates personal and team work, filters archived applications and keeps completed interviews distinct',async()=>{
  const {db,client,viewer,book}=await fixture();try{
    const upcoming=await book('My Future',me,'2026-11-30T15:00');
    const done=await book('My Completed',me,'2026-11-30T10:00','done');
    await book('Team Candidate',other,'2026-11-30T16:00');
    const archived=await book('Deleted Test',me,'2026-11-30T09:00','done');await deleteRecord(client,org,me,archived.record.id);
    await book('Cancelled Test',me,'2026-11-30T11:00','cancelled');
    let data=await recruitmentDashboard(client,org,now,true,viewer);
    assert.deepEqual(data.myWork!.interviews.map(iv=>iv.id),[done.id,upcoming.id]);
    assert.equal(data.myWork!.interviews.filter(iv=>iv.status==='scheduled').length,1);
    assert.deepEqual(data.myWork!.scorecardsPending.map(c=>c.id),[done.card]);assert.equal(data.myWork!.scorecardsPending[0].canOpen,true);
    assert.equal(data.today.interviews.length,3);assert.ok(data.today.interviews.some(iv=>iv.panel?.includes('Harsh')));
    assert.equal(data.activeCandidates,4,'archived application is excluded; cancelled interviews do not archive their candidate');
    const personal=await interviewsBetween(client,org,new Date('2026-11-29T18:30Z'),new Date('2026-11-30T18:30Z'),{userId:me,all:false,mine:true});
    assert.equal(personal.length,2);assert.ok(personal.every(iv=>iv.panel.includes('Sanil')));
    await db.query('update recruitment_interviews set status=\'done\' where id=$1',[upcoming.id]);
    data=await recruitmentDashboard(client,org,now,false,viewer);
    assert.equal(data.myWork!.interviews.filter(iv=>iv.status==='scheduled').length,0);
    assert.equal(data.myWork!.scorecardsPending.length,2);
    assert.equal((await db.query('select id from recruitment_interviews where id=$1',[archived.id])).rows.length,1,'history is retained');
  }finally{await db.close();}
});

it('opens only the assigned scorecard through the existing form and refreshes pending work after submission',async()=>{
  const {db,client,viewer,book}=await fixture();try{
    const item=await book('Feedback Candidate',me,'2026-11-30T10:00','done');
    const deps={sendEmail:async()=>{throw new Error('Opening a form must not email anyone');},scorecardLink:async(_org,card)=>`https://app.test/score/${card.id}`,appUrl:'https://app.test',now:()=>now} as FlowDeps;
    assert.match((await openOwnScorecard(client,org,me,item.card,deps)).url!,/\/score\//);
    await assert.rejects(openOwnScorecard(client,org,other,item.card,deps),{status:403});
    await assert.rejects(openOwnScorecard(client,'30000000-0000-4000-8000-000000000001',me,item.card,deps),{status:404});
    await assert.rejects(setScorecardDismissed(client,org,other,item.card,true),{status:404});
    await assert.rejects(setScorecardDismissed(client,randomUUID(),me,item.card,true),{status:404});
    await setScorecardDismissed(client,org,me,item.card,true);
    const hidden=await recruitmentDashboard(client,org,now,false,viewer);
    assert.equal(hidden.myWork!.scorecardsPending.length,0);
    assert.deepEqual(hidden.myWork!.scorecardsDismissed?.map(c=>c.id),[item.card]);
    assert.equal((await recruitmentDashboard(client,org,now,false,{...viewer,userId:other})).today.scorecardsPending.length,1);
    await setScorecardDismissed(client,org,me,item.card,false);
    assert.equal((await recruitmentDashboard(client,org,now,false,viewer)).myWork!.scorecardsPending.length,1);
    await submitScorecard(client,item.card,{ratings:Object.fromEntries(SCORECARD_SKILLS.map(skill=>[skill,4])),overall:4,recommendation:'proceed',comments:'Good'},now);
    assert.equal((await recruitmentDashboard(client,org,now,false,viewer)).myWork!.scorecardsPending.length,0);
    await assert.rejects(setScorecardDismissed(client,org,me,item.card,true),{status:404});
    await assert.rejects(openOwnScorecard(client,org,me,item.card,deps),{status:409});
    const archived=await book('Archived Feedback',me,'2026-11-30T09:00','done');await deleteRecord(client,org,me,archived.record.id);
    await assert.rejects(openOwnScorecard(client,org,me,archived.card,deps),{status:409});
  }finally{await db.close();}
});

it('grounds AI wording in fresh personal facts, isolates users, and never sends candidate identity to the model',async()=>{
  const {db,client,viewer,book}=await fixture();try{
    const item=await book('Private Candidate',me,'2026-11-30T15:00');
    let calls=0;
    const caller:JsonCaller=async req=>{calls++;assert.ok(!req.user.includes('Private Candidate'));assert.equal(req.accept?.('{"text":"There are 8 interviews and {{scorecards}} cards, {{remaining}}."}'),false);assert.equal(req.accept?.('{"text":"{{remaining}} and {{scorecards}} {{invented}}"}'),false);assert.equal(req.accept?.('{"text":"{{remaining}} and {{scorecards}} {{constructor}}"}'),false);return {text:'{"text":"You have {{remaining}} interviews still scheduled and {{scorecards}} scorecards pending. Next is {{next}}."}',model:'test'};};
    let data=await recruitmentDashboard(client,org,now,false,viewer);
    const first=await dashboardBrief(org,me,data,'mine',now,caller);assert.match(first.text,/1 interviews/);assert.match(first.text,/Private Candidate/);
    await dashboardBrief(org,me,data,'mine',now,caller);assert.equal(calls,1);
    await dashboardBrief(org,other,data,'mine',now,caller);assert.equal(calls,2,'cache is per user');
    await db.query('update recruitment_interviews set status=\'done\' where id=$1',[item.id]);
    data=await recruitmentDashboard(client,org,new Date('2026-11-30T13:00Z'),false,viewer);
    const changed=await dashboardBrief(org,me,data,'mine',now,async()=>({text:'{"text":"You have {{remaining}} interviews still scheduled and {{scorecards}} scorecards pending."}',model:'test'}));
    assert.notEqual(changed.snapshot,first.snapshot);
    assert.match(changed.text,/0 interviews/);assert.match(changed.text,/1 scorecards/);
    await assert.rejects(dashboardBrief(org,randomUUID(),data,'mine',now,async()=>{throw new Error('No model');}),/No model/);
  }finally{await db.close();}
});

it('registers the briefing model job and safely preserves model settings when its migration is rerun',async()=>{
  const db=await freshDb();try{
    const sql=readFileSync('supabase/migrations/20261129000013_recruitment_dashboard_brief.sql','utf8');
    await db.exec(sql);await db.query("insert into task_manager_ai_models(job,models) values('candidate_dashboard_brief',array['configured-model'])");await db.exec(sql);
    assert.ok(AI_JOBS.some(job=>job.key==='candidate_dashboard_brief'));
    assert.deepEqual((await db.query<{models:string[]}>('select models from task_manager_ai_models where job=\'candidate_dashboard_brief\'')).rows[0].models,['configured-model']);
  }finally{await db.close();}
});
