import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {it} from 'node:test';
import {freshDb} from './db-stub';
import {interviewCalendar} from '../../backend/lib/candidates/flow-message';
import {toOutreachSettings,DEFAULT_OUTREACH} from '../../backend/lib/candidates/outreach-settings';
import {audit} from '../../backend/lib/candidates/audit';
import type {SupabaseClient} from '@supabase/supabase-js';

it('enforces contact uniqueness within an organisation without deleting conflicts',async()=>{
 const db=await freshDb();try{
 await db.exec(readFileSync('supabase/migrations/20261129000007_recruitment_workflow_completion.sql','utf8'));
 const org='11111111-1111-4111-8111-111111111111';await db.query('insert into organizations(id) values($1)',[org]);
 await db.query("insert into candidates(organization_id,full_name,email_key,phone_key) values($1,'One','one@example.test','9876543210')",[org]);
 await assert.rejects(db.query("insert into candidates(organization_id,full_name,email_key) values($1,'Two','one@example.test')",[org]),/unique/);
 await assert.rejects(db.query("insert into candidates(organization_id,full_name,phone_key) values($1,'Two','9876543210')",[org]),/unique/);
 assert.equal((await db.query('select id from candidates')).rows.length,1);
 }finally{await db.close();}
});
it('creates calendar updates with stable identity and escapes untrusted fields',()=>{
 const first=interviewCalendar('same','2026-12-01T10:00:00Z','Engineer\nInterview','Office, floor 2').content.toString();
 const cancelled=interviewCalendar('same','2026-12-01T11:00:00Z','Engineer','Office',true).content.toString();
 assert.match(first,/UID:same@autopilot.local/);assert.match(first,/DTEND:20261201T110000Z/);assert.match(first,/SUMMARY:Engineer\\nInterview/);assert.match(cancelled,/METHOD:CANCEL/);
});
it('adds editable event templates to existing settings and records request IP',async()=>{
 const settings=toOutreachSettings({...DEFAULT_OUTREACH,templates:[]});assert.ok(settings.templates.some(t=>t.id==='email_offer_reminder'));assert.ok(settings.templates.some(t=>t.id==='wa_interview_cancelled'));
 let row:Record<string,unknown>={};const client={from:()=>({insert:async(value:Record<string,unknown>)=>{row=value;return{error:null};}})} as unknown as SupabaseClient;
 assert.ok(await audit(client,'org',{id:'user',name:'HR',ip:'127.0.0.1'},{action:'export',entityType:'candidates'}));assert.equal(row.ip,'127.0.0.1');
});
