import { changeRecordWithHistory } from '../../backend/lib/candidates/actions';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import { reviewSheet } from '../../backend/lib/candidates/import-review';
import { importSheet } from '../../backend/lib/candidates/import';
import { audit } from '../../backend/lib/candidates/audit';
import type { SupabaseClient } from '@supabase/supabase-js';
import { canActAtApprovalLevel } from '../../backend/lib/candidates/access';
import { filterRecords, parseFilters } from '../../backend/lib/candidates/filter-search';
import { createRecord } from '../../backend/lib/candidates/records';
import { freshDb } from './db-stub';
import { pgliteSupabase } from './pglite-supabase';

const org='11111111-1111-4111-8111-111111111111', user='22222222-2222-4222-8222-222222222222';

it('requires business approval roles even for system administrators',()=>{
  assert.equal(canActAtApprovalLevel({isMasterAdmin:false,orgRoles:['tech']},'hod'),true);
  assert.equal(canActAtApprovalLevel({isMasterAdmin:true,orgRoles:[]},'hod'),false);
  for(const role of ['tech','org_admin','org_super_admin','system_admin']) for(const level of ['hiring_manager','hr_head','director']) assert.equal(canActAtApprovalLevel({isMasterAdmin:true,orgRoles:[role]},level),role==='org_super_admin' && level==='director');
  assert.equal(canActAtApprovalLevel({isMasterAdmin:true,orgRoles:['tech','hr_head']},'hr_head'),true);
  assert.equal(canActAtApprovalLevel({isMasterAdmin:false,orgRoles:['director']},'director'),true);
});

it('previews mapped files without publishing, approves once, preserves legacy details and queues uncertain name+DOB matches',async()=>{
  const db=await freshDb();try {
    await db.query('insert into organizations(id) values ($1)',[org]);await db.query('insert into auth.users(id) values ($1)',[user]);
    const client=pgliteSupabase(db);
    const first=await createRecord(client,org,user,{fullName:'Asha',dateOfBirth:'1990-01-01',email:'asha@example.test',expectedAnnualCtc:900000});
    const args={orgId:org,userId:user,bytes:new TextEncoder().encode('Person,Birthday,Annual pay,Mystery\nAsha,1990-01-01,12 LPA,Certificate checked\nNo contact,1995-01-01,,Call later'),fileName:'mapped.csv',mapping:{Person:'fullName',Birthday:'dateOfBirth','Annual pay':'expectedAnnualCtc'},headerRow:1,options:{mode:'new'}};
    const preview=await reviewSheet(client,args);assert.ok(preview.preview);
    assert.equal(preview.preview.report.merged,0);assert.equal(preview.preview.report.rejected,1);assert.equal(preview.preview.report.flagged,2);
    assert.equal((await db.query('select id from candidate_sheets')).rows.length,0);
    await assert.rejects(reviewSheet(client,{...args,bytes:new TextEncoder().encode('Person,Birthday\nTampered,1990-01-01'),reviewId:preview.reviewId}),{status:409});
    const approved=await reviewSheet(client,{...args,reviewId:preview.reviewId});
    await importSheet(client,{orgId:org,userId:user,userEmail:null,fileName:args.fileName,parsed:approved.parsed,mode:'new',existing:null,expectedPlanHash:approved.planHash});
    await assert.rejects(reviewSheet(client,{...args,reviewId:preview.reviewId}),{status:409});
    const people=(await db.query<{id:string;expected_ctc:string}>('select id,expected_ctc from candidates where full_name=\'Asha\'')).rows;
    assert.equal(people.length,1);assert.equal(people[0].id,first.record.candidateId);assert.equal(Number(people[0].expected_ctc),900000);
    const review=(await db.query<{payload:{_raw:unknown}}>('select payload from candidate_identity_reviews')).rows[0];assert.match(JSON.stringify(review.payload),/Certificate checked/);

    const defaults=await filterRecords(client,org,parseFilters({}),1,50);
    assert.ok(defaults.records.every(r=>r.fullName==='Asha'));
    assert.ok((await filterRecords(client,org,parseFilters({includeIncomplete:true}),1,50)).records.some(r=>r.fullName==='No contact' && r.incomplete));
    const incomplete=(await filterRecords(client,org,parseFilters({includeIncomplete:true}),1,50)).records.find(r=>r.incomplete)!;
    await changeRecordWithHistory(client,org,{id:user,name:'HR'},incomplete.id,{email:'updated@example.test'});
    assert.ok((await filterRecords(client,org,parseFilters({}),1,50)).records.some(r=>r.id===incomplete.id));
    await assert.rejects(changeRecordWithHistory(client,org,{id:user,name:'HR'},incomplete.id,{status:'rejected'}),{status:400});
    await changeRecordWithHistory(client,org,{id:user,name:'HR'},incomplete.id,{status:'rejected',actionRemark:'Missing required qualification'});
    assert.equal((await db.query<{remark:string}>("select remark from candidate_actions where application_id=$1 and to_value='rejected'",[incomplete.id])).rows[0].remark,'Missing required qualification');
    const raw=JSON.stringify((await db.query('select mapping,options from candidate_import_reviews')).rows);
    assert.ok(!raw.includes('Certificate checked') && !raw.includes('1990-01-01'));
  }finally{await db.close();}
});

it('combines multi-select, annual CTC, contact dates and past roles; excludes private profiles',async()=>{
  const db=await freshDb({identity:false});try{
    await db.query('insert into organizations(id) values ($1)',[org]);await db.query('insert into auth.users(id) values ($1)',[user]);
    await db.exec('create role service_role');
    await db.exec(readFileSync('supabase/migrations/20261128000004_recruitment_followups.sql','utf8'));
    await db.exec(readFileSync('supabase/migrations/20261128000006_recruitment_privacy.sql','utf8'));
    await db.exec(readFileSync('supabase/migrations/20261129000006_recruitment_candidate_search.sql','utf8'));
    await db.exec(readFileSync('supabase/migrations/20261129000012_candidate_identity.sql','utf8'));
    const client=pgliteSupabase(db);
    const {record}=await createRecord(client,org,user,{fullName:'Test',phone:'9876543210',role:'Engineer',status:'in_process',candidateSource:'Portal',currentDesignation:'Lead',expectedAnnualCtc:1200000,currentInhand:60000,state:'Maharashtra',willingToRelocate:true,alternatePhone:'9876543211',certifications:['Safety'],lastWorkingDay:'2026-12-01'});
    await db.query("update candidates set consent_status='verified',consent_at=now(),consent_basis='Verified by HR',last_contacted_at='2026-01-01T10:00:00+05:30' where id=$1",[record.candidateId]);
    const [position]=(await db.query<{id:string}>("insert into candidate_positions(organization_id,title,created_by) values($1,'Old role',$2) returning id",[org,user])).rows;
    await db.query('insert into candidate_position_members(organization_id,position_id,candidate_id,application_id,added_by,deleted_at) values($1,$2,$3,$4,$5,now())',[org,position.id,record.candidateId,record.id,user]);
    const filters=parseFilters({roles:['Engineer','Sales'],designations:['Lead'],sources:['Portal'],statuses:['others','in_process'],salaryType:'ctc',salaryBasis:'expected',salaryUnit:'year',salaryMin:11,salaryMax:13,contactedAfter:'2026-01-01',contactedBefore:'2026-01-01',notContactedDays:180,appliedPositionId:position.id});
    let results=await filterRecords(client,org,filters,1,50);assert.equal(results.records.length,1);assert.ok(results.records[0].lastContactedAt);assert.equal(results.records[0].expectedAnnualCtc,1200000);
    assert.equal((await filterRecords(client,org,parseFilters({...filters,sources:['Other']}),1,50)).records.length,0);
    await db.query('update candidates set do_not_contact_at=now() where id=$1',[record.candidateId]);
    results=await filterRecords(client,org,parseFilters({includeIncomplete:true}),1,50);assert.equal(results.records.length,0);
    assert.throws(()=>parseFilters({contactedAfter:'2026-02-30'}),{status:400});
    assert.throws(()=>parseFilters({contactedAfter:'2026-02-02',contactedBefore:'2026-01-01'}),{status:400});
  }finally{await db.close();}
});

it('reports audit storage failure so exports cannot proceed',async()=>{
  for(const error of [null,{message:'Storage unavailable'}]){
    const client={from:()=>({insert:async()=>({error})})} as unknown as SupabaseClient;
    assert.equal(await audit(client,org,null,{action:'export',entityType:'candidates'}),!error);
  }
});
