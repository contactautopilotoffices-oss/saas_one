import assert from 'node:assert/strict';
import {it} from 'node:test';
import {freshDb} from './db-stub';
import {pgliteSupabase} from './pglite-supabase';
import {createRecord,updateRecord} from '../../backend/lib/candidates/records';
import {listAudit,requireAudit} from '../../backend/lib/candidates/audit';
import {parseEmployeeMaster,importEmployeeMaster,joiningRows} from '../../backend/lib/candidates/integration-files';
import {checkIntegrationHealth} from '../../backend/lib/candidates/integration-health';
import {recruitmentDashboard} from '../../backend/lib/candidates/recruitment-dashboard';
import {candidateFlowMessage} from '../../backend/lib/candidates/flow-message';
import {saveRecruitmentConfig} from '../../backend/lib/candidates/requisitions';
import {csvRecordCount} from '../../frontend/components/candidates/export-csv';
import {workingDaysBetween} from '../../backend/lib/candidates/workdays';
import type {SupabaseClient} from '@supabase/supabase-js';
const org='11111111-1111-4111-8111-111111111111',user='22222222-2222-4222-8222-222222222222';
async function setup(){const db=await freshDb();await db.query('insert into organizations(id) values($1)',[org]);await db.query('insert into auth.users(id) values($1)',[user]);await db.query("insert into users(id,full_name,email) values($1,'HR','hr@example.test')",[user]);return {db,client:pgliteSupabase(db)};}
it('keeps immutable old/new candidate values and erases private values upon removal',async()=>{
 const {db,client}=await setup();try{
 await db.exec('create trigger candidate_audit after update on candidates for each row execute function recruitment_record_change()');
 const {record}=await createRecord(client,org,user,{fullName:'Private Person',email:'private@example.test',currentAnnualCtc:600000});
 await updateRecord(client,org,user,record.id,{currentAnnualCtc:900000,state:'Goa'});
 const rows=(await db.query<{audit_id:string;before_value:{current_ctc:number};after_value:{current_ctc:number}}>('select * from recruitment_audit_values')).rows;
 const salary=rows.find(r=>r.after_value.current_ctc===900000)!;assert.equal(salary.before_value.current_ctc,600000);
 await assert.rejects(db.query("update recruitment_audit_values set after_value='{}' where audit_id=$1",[salary.audit_id]),/immutable/);
 assert.ok((await listAudit(client,org,{privateDetails:true})).entries.some(e=>(e.after as {current_ctc?:number})?.current_ctc===900000));
 assert.ok((await listAudit(client,org,{privateDetails:false})).entries.every(e=>e.before===null && e.after===null));
 await db.query('update candidates set removed_at=now() where id=$1',[record.candidateId]);assert.equal((await db.query('select audit_id from recruitment_audit_values')).rows.length,0);
 assert.ok((await db.query('select id from recruitment_audit_log')).rows.length>0);
 }finally{await db.close();}
});
it('imports the employee reference file and exports joiners in the supplied Qandle column order',async()=>{
 const {db,client}=await setup();try{
 const bytes=new TextEncoder().encode('Employee name,Email,Department,Designation,Location,Manager email\nAsha,asha@example.test,Operations,Lead,Mumbai,manager@example.test');
 assert.equal(await importEmployeeMaster(client,org,bytes),1);assert.equal(await importEmployeeMaster(client,org,bytes),1);assert.equal((await db.query('select email from recruitment_employee_master')).rows.length,1);
 assert.throws(()=>parseEmployeeMaster(new TextEncoder().encode('Employee name,Email\nAsha,bad-email')),{status:400});
 assert.throws(()=>parseEmployeeMaster(new TextEncoder().encode('Employee name,Email\nA,a@example.test\nB,a@example.test')),{status:400});
 await db.query("insert into recruitment_integration_config values($1,'[{\"header\":\"Work email\",\"field\":\"email\"},{\"header\":\"Employee\",\"field\":\"fullName\"}]')",[org]);
 const {record}=await createRecord(client,org,user,{fullName:'Asha',email:'asha@example.test'});
 const [position]=(await db.query<{id:string}>("insert into candidate_positions(organization_id,title) values($1,'Role') returning id",[org])).rows;
 await db.query("insert into recruitment_interviews(id,organization_id,candidate_id,position_id,status,at,at_local) values(gen_random_uuid(),$1,$2,$3,'done',now(),'2026-11-29T10:00')",[org,record.candidateId,position.id]);
 await db.query("insert into recruitment_offers(organization_id,candidate_id,application_id,position_id,status,proposed_ctc) values($1,$2,$3,$4,'joined',600000)",[org,record.candidateId,record.id,position.id]);
 assert.deepEqual(await joiningRows(client,org),[['Work email','Employee'],['asha@example.test','Asha']]);
 }finally{await db.close();}
});
it('runs daily integration checks once, reports fallback status, and alerts HR on failures',async()=>{
 const {db,client}=await setup();try{
 await saveRecruitmentConfig(client,org,{hrHead:{userId:user}});
 const developer='33333333-3333-4333-8333-333333333333';
 await db.query('insert into auth.users(id) values($1)',[developer]);await db.query("insert into users(id,email) values($1,'developer@example.test')",[developer]);await db.query("insert into organization_memberships(organization_id,user_id,role,is_active) values($1,$2,'tech',true)",[org,developer]);
 let alerts=0,emails=0;const deps={appUrl:'https://app.test',async sendEmail(){emails++;},async notifyInApp(ids:string[]){assert.ok(ids.includes(developer));alerts++;},async scorecardLink(){return null;}};
 const now=new Date('2026-11-29T09:00:00+05:30');await checkIntegrationHealth(client,org,deps,now);await checkIntegrationHealth(client,org,deps,now);
 assert.equal(alerts,1);assert.equal(emails,2);assert.equal((await db.query('select system from recruitment_integration_health')).rows.length,8);
 }finally{await db.close();}
});
it('shows approval-based role age and database totals, and reports missing message placeholders',async()=>{
 const {db,client}=await setup();try{
 const {record}=await createRecord(client,org,user,{fullName:'Asha',email:'asha@example.test'});
 await db.query("update candidates set created_at='2026-11-28T10:00:00Z' where id=$1",[record.candidateId]);
 const [p]=(await db.query<{id:string}>("insert into candidate_positions(organization_id,title,created_at) values($1,'Role','2026-11-01T00:00:00Z') returning id",[org])).rows;
 await db.query("insert into recruitment_requisitions(organization_id,position_id,role_title,status,decided_at) values($1,$2,'Role','approved','2026-11-27T05:30:00Z')",[org,p.id]);
 const now=new Date('2026-11-30T10:00:00Z');const dashboard=await recruitmentDashboard(client,org,now);
 assert.equal(dashboard.database?.total,1);assert.equal(dashboard.database?.addedThisMonth,1);assert.equal(dashboard.roles[0].daysOpen,workingDaysBetween(new Date('2026-11-27T05:30:00Z'),now));
 let sent=0;await assert.rejects(candidateFlowMessage(client,org,{async sendEmail(){sent++;}},'joining_instructions',record.candidateId,{role:'Role'}),/joining_date/);assert.equal(sent,0);
 }finally{await db.close();}
});
it('blocks downloads when auditing fails and counts multiline CSV records correctly',async()=>{
 const client={from:()=>({insert:async()=>({error:{message:'unavailable'}})})} as unknown as SupabaseClient;
 await assert.rejects(requireAudit(client,org,null,{action:'export',entityType:'test'}),{status:503});
 assert.equal(csvRecordCount('Name,Note\r\nA,"Two\nlines"\r\nB,"Say ""hi"""'),2);
});

it('stores message details before delivery and falls back to email after a definite WhatsApp refusal',async()=>{
 const {db,client}=await setup();try{
 const {record}=await createRecord(client,org,user,{fullName:'Asha',email:'asha@example.test',phone:'9876543210'});
 let emails=0;
 const sent=await candidateFlowMessage(client,org,{async sendEmail(){emails++;assert.equal((await db.query("select id from recruitment_message_log where status='pending'")).rows.length,1);},async sendWhatsApp(){assert.equal((await db.query("select id from recruitment_message_log where status='pending'")).rows.length,1);return{success:false,error:'Provider refused'};}},'prejoining',record.candidateId,{role:'Engineer',joining_date:'2026-12-01',recruiter_name:'HR',recruiter_contact:'hr@example.test'},undefined,{id:user,name:'HR'});
 assert.equal(sent,1);assert.equal(emails,1);
 const rows=(await db.query<{status:string;template_id:string;content:string;sent_by:string}>('select status,template_id,content,sent_by from recruitment_message_log order by created_at')).rows;
 assert.equal(rows.length,2);assert.ok(rows.some(r=>r.status==='sent'&&r.template_id.endsWith('/email-fallback')));assert.ok(rows.every(r=>r.content.includes('Engineer')&&r.sent_by===user));
 }finally{await db.close();}
});
