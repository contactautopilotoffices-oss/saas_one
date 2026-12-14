import assert from 'node:assert/strict';
import {it} from 'node:test';
import {readFileSync} from 'node:fs';
import {freshDb} from './db-stub';
import {pgliteSupabase} from './pglite-supabase';
import {createRecord} from '../../backend/lib/candidates/records';
import {recordResponse} from '../../backend/lib/candidates/hiring';
import {generateMonthlyRecruitmentPack} from '../../backend/lib/candidates/monthly-recruitment';
import {saveOutreachSettings} from '../../backend/lib/candidates/requisitions';
import {DEFAULT_OUTREACH,DEFAULT_OFFER} from '../../backend/lib/candidates/outreach-settings';
const org='11111111-1111-4111-8111-111111111111',user='22222222-2222-4222-8222-222222222222';
async function setup(){const db=await freshDb();await db.exec('create role service_role');await db.exec(readFileSync('supabase/migrations/20261128000005_recruitment_sourcing_reports.sql','utf8'));await db.query('insert into organizations(id) values($1)',[org]);await db.query('insert into auth.users(id) values($1)',[user]);await db.query("insert into users(id,full_name) values($1,'HR')",[user]);return{db,client:pgliteSupabase(db)};}
it('atomically closes only the declined application pipeline, preserves searchability, and rolls back on missing history',async()=>{
 const {db,client}=await setup();try{
 const {record}=await createRecord(client,org,user,{fullName:'Candidate',email:'candidate@example.test',status:'interview'});
 const {record:other}=await createRecord(client,org,user,{fullName:'Candidate',email:'candidate@example.test',role:'Other role'});
 const [p]=(await db.query<{id:string}>("insert into candidate_positions(organization_id,title) values($1,'Engineer') returning id",[org])).rows;
 await db.query("insert into recruitment_requisitions(organization_id,position_id,role_title,status) values($1,$2,'Engineer','approved')",[org,p.id]);
 await db.query("insert into candidate_position_members(organization_id,position_id,candidate_id,application_id,stage) values($1,$2,$3,$4,'offer')",[org,p.id,record.candidateId,record.id]);
 await db.query("insert into recruitment_interviews(id,organization_id,position_id,candidate_id,at,at_local,status) values(gen_random_uuid(),$1,$2,$3,now(),'2026-11-29T11:00','done')",[org,p.id,record.candidateId]);
 const [offer]=(await db.query<{id:string}>("insert into recruitment_offers(organization_id,position_id,candidate_id,application_id,status,proposed_ctc) values($1,$2,$3,$4,'approved',600000) returning id",[org,p.id,record.candidateId,record.id])).rows;
 await db.query("update recruitment_offers set status='released' where id=$1",[offer.id]);
 assert.equal((await db.query<{status:string}>('select status from candidate_filter_records where id=$1',[record.id])).rows[0].status,'offered');
 await db.exec("create function fail_decline_history() returns trigger language plpgsql as $$ begin if new.meta->>'kind'='offer_declined' then raise exception 'History unavailable'; end if; return new; end $$; create trigger fail_decline_history before insert on candidate_actions for each row execute function fail_decline_history()");
 await assert.rejects(recordResponse(client,org,{id:user,name:'HR'},offer.id,{response:'declined',reason:'Accepted another job'}));
 assert.equal((await db.query<{status:string}>('select status from recruitment_offers where id=$1',[offer.id])).rows[0].status,'released');
 assert.equal((await db.query<{stage:string}>('select stage from candidate_position_members where application_id=$1',[record.id])).rows[0].stage,'offer');
 await db.exec('drop trigger fail_decline_history on candidate_actions');
 await recordResponse(client,org,{id:user,name:'HR'},offer.id,{response:'declined',reason:'Accepted another job'});
 const [application]=(await db.query<{status:string;remark:string}>('select status,remark from candidate_applications where id=$1',[record.id])).rows;
 assert.equal(application.status,'declined');assert.match(application.remark,/Offer declined: Accepted another job/);
 assert.equal((await db.query<{stage:string}>('select stage from candidate_position_members where application_id=$1',[record.id])).rows[0].stage,'backout');
 assert.equal((await db.query<{status:string}>('select status from candidate_applications where id=$1',[other.id])).rows[0].status,'new');
 assert.equal((await db.query('select id from candidate_filter_records where id=$1 and sheet_live and deleted_at is null',[record.id])).rows.length,1);
 assert.equal((await db.query<{status:string}>('select status from candidate_positions where id=$1',[p.id])).rows[0].status,'open');
 }finally{await db.close();}
});
it('waits for a non-holiday working day to generate the monthly pack and defaults within-band offers to HR Head only',async()=>{
 const {db,client}=await setup();try{
 assert.equal(DEFAULT_OFFER.directorAlways,false);
 assert.equal(DEFAULT_OFFER.hiringManagerApproves,false);
 await saveOutreachSettings(client,org,{...DEFAULT_OUTREACH,holidays:['2026-12-01']});
 assert.equal(await generateMonthlyRecruitmentPack(client,org,new Date('2026-12-01T09:00:00+05:30')),false);
 assert.equal((await db.query('select month from recruitment_monthly_reports')).rows.length,0);
 assert.equal(await generateMonthlyRecruitmentPack(client,org,new Date('2026-12-02T09:00:00+05:30')),true);
 assert.equal(await generateMonthlyRecruitmentPack(client,org,new Date('2026-12-03T09:00:00+05:30')),false);
 }finally{await db.close();}
});
