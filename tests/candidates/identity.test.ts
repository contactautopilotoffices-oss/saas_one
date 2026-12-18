import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {it} from 'node:test';
import {createRecord,listRecords,updateRecord} from '../../backend/lib/candidates/records';
import {importSheet} from '../../backend/lib/candidates/import';
import {parseSheet} from '../../backend/lib/candidates/parse-sheet';
import {filterRecords,parseFilters} from '../../backend/lib/candidates/filter-search';
import {listIdentityReviews,resolveIdentityReview} from '../../backend/lib/candidates/identity-review';
import {CandidateIdentityReview,saveCandidateIdentity} from '../../backend/lib/candidates/identity';
import {attachCandidateResume} from '../../backend/lib/candidates/attach-resume';
import {processResumeExtraction} from '../../backend/lib/candidates/resume-extract';
import {listActions} from '../../backend/lib/candidates/actions';
import type {ResumeStorage} from '../../backend/lib/candidates/resumes';
import {freshDb} from './db-stub';
import {pgliteSupabase} from './pglite-supabase';

const org='11111111-1111-4111-8111-111111111111', user='22222222-2222-4222-8222-222222222222';
const migration=readFileSync('supabase/migrations/20261129000012_candidate_identity.sql','utf8');
async function fixture(legacy=false){
  const db=await freshDb({identity:false});await db.exec('create role service_role');
  for(const name of ['20261122000002_recruitment_mail','20261128000004_recruitment_followups','20261128000005_recruitment_sourcing_reports','20261128000006_recruitment_privacy','20261129000011_remove_candidate_consent_review'])await db.exec(readFileSync(`supabase/migrations/${name}.sql`,'utf8'));
  await db.query('insert into organizations(id) values ($1)',[org]);await db.query('insert into auth.users(id) values ($1)',[user]);
  await db.query("insert into users(id,full_name,email) values ($1,'Recruiter','hr@example.test')",[user]);
  if(!legacy){await db.exec(migration);await db.exec(readFileSync('supabase/migrations/20261129000016_candidate_enrichment.sql','utf8'));}
  return {db,client:pgliteSupabase(db)};
}

it('reuses one profile across manual entry, sheets, resume and application sources, retaining alternate contacts and HR edits',async()=>{
  const {db,client}=await fixture();try{
    const first=await createRecord(client,org,user,{fullName:'Asha Rao',email:'ASHA@example.test',phone:'+91 98765 43210',dateOfBirth:'1990-01-01',currentOrganization:'HR verified company'});
    await assert.rejects(createRecord(client,org,user,{fullName:'Asha Rao',dateOfBirth:'1990-01-01',email:'changed-contact@example.test'}),CandidateIdentityReview);
    const parsed=parseSheet(new TextEncoder().encode('Full name,Email,Phone,Current organization,Role\nAsha Rao,asha@example.test,9876543210,Old spreadsheet company,Designer'),'new.csv');
    await importSheet(client,{orgId:org,userId:user,userEmail:'hr@example.test',fileName:'new.csv',parsed,mode:'new',existing:null});
    const resume=await createRecord(client,org,user,{fullName:'Asha Rao',email:'asha.other@example.test',phone:'09876543210',role:'Analyst'},
      {kind:'resume',reference:'file-one',contacts:{emails:['asha.other@example.test','asha@example.test'],phones:['9876543210']}});
    const form=await createRecord(client,org,null,{fullName:'Asha Rao',email:'asha.other@example.test',role:'Engineer'},{kind:'application',reference:'application-one'});
    assert.equal(first.record.candidateId,resume.record.candidateId);assert.equal(form.record.candidateId,first.record.candidateId);
    assert.equal((await db.query<{n:number}>('select count(*)::int n from candidates')).rows[0].n,1);
    assert.equal((await listRecords(client,org,{distinctCandidates:true})).total,1);
    const filtered=await filterRecords(client,org,parseFilters({}),1,20,undefined,true);assert.equal(filtered.total,1);
    assert.equal(filtered.records[0].currentOrganization,'HR verified company');
    assert.equal((await listRecords(client,org,{q:'Designer',distinctCandidates:true})).total,1,'a match in another source still finds this profile');
    await updateRecord(client,org,user,first.record.id,{email:'asha.new@example.test'});
    assert.equal((await saveCandidateIdentity(client,org,{full_name:'Asha Rao',email:'asha@example.test'},{actor:user,source:'mail',reference:'mail-one'})).candidateId,first.record.candidateId);
    assert.equal((await listRecords(client,org,{q:'asha@example.test',distinctCandidates:true})).total,1,'historical contacts remain searchable');
    const ai=await client.rpc('hybrid_search_candidates',{p_organization_id:org});assert.ifError(ai.error);assert.equal(ai.data.length,1);assert.equal(ai.data[0].matching_count,1);
    const concurrent=await Promise.all([0,1].map(i=>createRecord(client,org,user,{fullName:'New Candidate',email:'concurrent@example.test'},{kind:'resume',reference:`simultaneous-${i}`})));
    assert.equal(concurrent[0].record.candidateId,concurrent[1].record.candidateId);
  }finally{await db.close();}
});

it('keeps cross-contact and mismatched-name identities in HR review without overwriting either profile',async()=>{
  const {db,client}=await fixture();try{
    const a=await createRecord(client,org,user,{fullName:'Asha Priya Rao',email:'asha@example.test',phone:'9876543210'});
    const b=await createRecord(client,org,user,{fullName:'Priya Shah',email:'priya@example.test',phone:'9876543211'});
    await assert.rejects(createRecord(client,org,user,{fullName:'Asha Priya Rao',email:'asha@example.test',phone:'9876543211'}),CandidateIdentityReview);
    await assert.rejects(createRecord(client,org,user,{fullName:'Completely Different',email:'asha@example.test'}),CandidateIdentityReview);
    await assert.rejects(createRecord(client,org,user,{fullName:'Asha Deepa Rao',email:'asha@example.test'}),CandidateIdentityReview);
    assert.equal((await db.query<{n:number}>('select count(*)::int n from candidates')).rows[0].n,2);
    const reviews=await listIdentityReviews(client,org);assert.equal(reviews.total,3);
    const review=reviews.reviews.find(r=>r.candidate_ids.length===2)!;
    await resolveIdentityReview(client,org,user,{reviewId:review.id,decision:'attach',targetId:a.record.candidateId,email:'asha@example.test',phone:'9876543210'});
    assert.equal((await listRecords(client,org,{distinctCandidates:true})).total,2);
    assert.equal((await db.query<{phone:string}>('select phone from candidates where id=$1',[b.record.candidateId])).rows[0].phone,'9876543211');
    await assert.rejects(resolveIdentityReview(client,'33333333-3333-4333-8333-333333333333',user,{reviewId:review.id,decision:'attach',targetId:a.record.candidateId}),{status:404});
    await assert.rejects(db.query("insert into candidates(organization_id,full_name,email,email_key) values ($1,'Bypass','asha@example.test','asha@example.test')",[org]),/belong to another candidate/);
  }finally{await db.close();}
});

it('applies the replacement PDF closed by the same merge without re-opening a name conflict',async()=>{
  const {db,client}=await fixture();try{
    await db.exec(readFileSync('supabase/migrations/20261216000005_candidate_profile_text_cache.sql','utf8'));
    await db.exec(readFileSync('supabase/migrations/20261218000003_candidate_merge_profile_text.sql','utf8'));
    const keep=(await createRecord(client,org,user,{fullName:'Asha',email:'asha@example.test',location:'Mumbai'})).record.candidateId;
    const donor=(await createRecord(client,org,user,{fullName:'Ashwini',phone:'9876543210'})).record.candidateId;
    const details={fullName:'Ashwini Rao',currentCompany:'HQ',currentDesignation:'Manager',location:'Pune',
      totalExperienceMonths:120,industry:'Facilities',skills:['Excel'],education:{ug:'BA',pg:null,ppg:null,institute:null},
      pastCompanies:[],preferredLocations:[],summary:'Operations'};
    const pdf=await db.query<{id:string}>(`insert into candidate_resume_files
      (organization_id,sha256,file_name,file_type,file_size,storage_path,status,text_status,extract_status,extracted,extract_error)
      values ($1,repeat('a',64),'new.pdf','application/pdf',100,'new','ready','ready','done',$2,'Identity review') returning id`,[org,JSON.stringify(details)]);
    const file=pdf.rows[0].id;
    const review=await db.query<{id:string}>(`insert into candidate_identity_reviews(organization_id,source,source_ref,payload,candidate_ids,reason)
      values ($1,'resume','old',$2,array[$3::uuid,$4::uuid],'contact conflict'),
             ($1,'resume',$5,$6,array[$3::uuid],'name conflict') returning id`,
      [org,JSON.stringify({full_name:'Ashwini Rao',_fileId:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'}),keep,donor,file,JSON.stringify({full_name:'ASHWINI RAO',_fileId:file})]);
    const decision={reviewId:review.rows[0].id,decision:'merge',targetId:keep,confirm:true};
    const result=await resolveIdentityReview(client,org,user,decision);
    assert.equal(result.resumeNotice,undefined);
    const saved=async()=> (await db.query<{candidate_id:string|null;extraction_confirmed_at:Date|null;extract_error:string|null}>(
      'select candidate_id,extraction_confirmed_at,extract_error from candidate_resume_files where id=$1',[file])).rows[0];
    const first=await saved();
    assert.equal(first.candidate_id,keep);
    assert.ok(first.extraction_confirmed_at);
    assert.equal(first.extract_error,null);
    assert.deepEqual((await db.query('select full_name,location,current_designation,total_exp_months,skills from candidates where id=$1',[keep])).rows,
      [{full_name:'Asha',location:'Mumbai',current_designation:'Manager',total_exp_months:120,skills:['Excel']}]);
    assert.equal((await listIdentityReviews(client,org)).total,0);
    await resolveIdentityReview(client,org,user,decision);
    assert.deepEqual(await saved(),first);
    await db.exec(readFileSync('supabase/migrations/20261217000001_resume_refresh_profile.sql','utf8'));
    await db.query("update candidate_resume_files set resume_text='Updated CV',extract_status='pending',extraction_confirmed_at=null where id=$1",[file]);
    const reread=await processResumeExtraction(client,org,{caller:async()=>({
      text:JSON.stringify({...details,skills:['HVAC']}),model:'test',usage:{input:10,output:5},
    })});
    assert.equal(reread.done,1);
    assert.equal((await saved()).candidate_id,keep);
    assert.equal((await listIdentityReviews(client,org)).total,0);
    assert.deepEqual((await db.query('select skills from candidates where id=$1',[keep])).rows,[{skills:['Excel','HVAC']}]);
  }finally{await db.close();}
});

it('seeds legacy duplicate reviews and merges confirmed profiles without deleting immutable history',async()=>{
  const {db,client}=await fixture(true);try{
    await db.exec('drop index candidates_unique_phone');
    await db.exec('drop index candidates_unique_email');
    const {rows}=await db.query<{id:string}>("insert into candidates(organization_id,full_name,email,email_key,phone,phone_key) values ($1,'Asha Rao','asha@example.test','asha@example.test','9876543210','9876543210'),($1,'Asha Rao','other@example.test','other@example.test','9876543210','9876543210'),($1,'Asha Rao','other@example.test','other@example.test','9876543211','9876543211') returning id",[org]);
    await db.query("update candidates set skills=array['Excel'],resume_text='Historic employer details' where id=$1",[rows[1].id]);
    for(const person of rows){await db.query("insert into candidate_applications(organization_id,candidate_id,role) values ($1,$2,'Designer')",[org,person.id]);await db.query("insert into candidate_actions(organization_id,candidate_id,action,remark) values ($1,$2,'remark','Keep this history')",[org,person.id]);}
    for(const person of rows)await db.query("insert into candidate_outreach(organization_id,candidate_id,kind,phone,campaign,status) values($1,$2,'shortlisted','919876543210','existing-template','sent')",[org,person.id]);
    await db.exec(migration);await db.exec(migration);
    for (const name of ['20261129000016_candidate_enrichment', '20261216000005_candidate_profile_text_cache',
      '20261218000003_candidate_merge_profile_text']) {
      await db.exec(readFileSync(`supabase/migrations/${name}.sql`, 'utf8'));
    }
    for (const person of rows) await db.query(`insert into candidate_profile_values
      (organization_id,candidate_id,field,value,source,source_ref,value_hash,state)
      values ($1,$2,'location',to_jsonb($2::uuid),'resume',$2::uuid::text,'test','accepted')`, [org,person.id]);
    const review=(await listIdentityReviews(client,org)).reviews.find(r=>r.payload.contactKind==='phone')!;assert.ok(review);
    await resolveIdentityReview(client,org,user,{reviewId:review.id,decision:'merge',targetId:rows[0].id,confirm:true});
    const overlapping=(await listIdentityReviews(client,org)).reviews[0];assert.ok(overlapping.candidate_ids.includes(rows[0].id));
    await resolveIdentityReview(client,org,user,{reviewId:overlapping.id,decision:'merge',targetId:rows[0].id,confirm:true});
    assert.equal((await listRecords(client,org,{distinctCandidates:true})).total,1);
    const cache = await db.query<{candidate_id:string;body:string}>('select candidate_id,body from candidate_profile_text');
    assert.deepEqual(cache.rows.map(r=>r.candidate_id), [rows[0].id]);
    for (const person of rows) assert.ok(cache.rows[0].body.includes(person.id));
    assert.equal((await listActions(client,org,rows[0].id)).filter(r=>r.remark==='Keep this history').length,3);
    assert.equal((await db.query<{n:number}>('select count(*)::int n from candidates')).rows[0].n,3,'original rows remain as history anchors');
    assert.equal((await db.query<{n:number}>('select count(*)::int n from candidate_applications where candidate_id=$1',[rows[0].id])).rows[0].n,3);
    assert.equal((await db.query<{n:number}>('select count(*)::int n from candidate_outreach')).rows[0].n,3,'all original delivery receipts survive the merge');
    const kept=(await db.query<{skills:string[];resume_text:string}>('select skills,resume_text from candidates where id=$1',[rows[0].id])).rows[0];assert.ok(kept.skills.includes('Excel'));assert.match(kept.resume_text,/Historic employer details/);
    assert.equal((await listIdentityReviews(client,org)).total,0);
  }finally{await db.close();}
});

it('lets HR correct contacts for different people without merging them and reinstates unique indexes',async()=>{
  const {db,client}=await fixture(true);try{
    await db.exec('drop index candidates_unique_email');
    const people=(await db.query<{id:string}>("insert into candidates(organization_id,full_name,email,email_key,phone,phone_key) values($1,'Asha Rao','shared@example.test','shared@example.test','9876543210','9876543210'),($1,'Priya Shah','shared@example.test','shared@example.test','9876543211','9876543211') returning id",[org])).rows;
    await db.exec(migration);
    const review=(await listIdentityReviews(client,org)).reviews[0];
    await resolveIdentityReview(client,org,user,{reviewId:review.id,decision:'correct',targetId:people[1].id,email:'priya@example.test'});
    assert.equal((await listIdentityReviews(client,org)).total,0);
    assert.equal((await db.query<{n:number}>('select count(*)::int n from candidates where merged_into is null')).rows[0].n,2);
    assert.equal((await db.query<{phone:string}>('select phone from candidates where id=$1',[people[1].id])).rows[0].phone,'9876543211');
    assert.equal((await client.rpc('candidate_finalize_identity_indexes',{})).data,true);
    await db.exec('drop index candidates_unique_email; set role service_role');
    try {assert.equal((await db.query<{ok:boolean}>('select candidate_finalize_identity_indexes() ok')).rows[0].ok,true);}finally{await db.exec('reset role');}
    assert.equal((await saveCandidateIdentity(client,org,{full_name:'Asha Rao',email:'shared@example.test'},{actor:user,source:'resume',reference:'corrected-test'})).candidateId,people[0].id);
  }finally{await db.close();}
});

it('attaches a resume through the existing library, supports retries, and queues an already-owned file for review',async()=>{
  const {db,client}=await fixture();try{
    const objects=new Map<string,Uint8Array>();
    const storage:ResumeStorage={
      async createSignedUploadUrl(path){return {data:{path,token:'test',signedUrl:'https://storage.test/upload'},error:null};},
      async createSignedUrl(){return {data:{signedUrl:'https://storage.test/read'},error:null};},async createSignedUrls(){return {data:[],error:null};},
      async list(prefix){return {data:[...objects].filter(([path])=>path.startsWith(`${prefix}/`)).map(([path,bytes])=>({name:path.slice((prefix?.length??0)+1),metadata:{size:bytes.length}})),error:null};},
      async remove(){return {data:[],error:null};},async download(path){return {data:new Blob([new Uint8Array(objects.get(path)!).buffer]),error:null};},
      async upload(path,bytes){objects.set(path,bytes);return {data:{path},error:null};},
    };
    const person=await createRecord(client,org,user,{fullName:'Asha Rao',email:'asha@example.test'});
    const file={name:'resume.pdf',bytes:new Uint8Array([37,80,68,70,45])};
    await assert.rejects(attachCandidateResume(client,storage,org,person.record.id,{id:user,email:'hr@example.test'},{...file,name:'unsafe.exe'}),{status:400});
    const attached=await attachCandidateResume(client,storage,org,person.record.id,{id:user,email:'hr@example.test'},file);
    assert.equal((await attachCandidateResume(client,storage,org,person.record.id,{id:user,email:'hr@example.test'},file)).fileId,attached.fileId);
    assert.equal(objects.size,1);
    const other=await createRecord(client,org,user,{fullName:'Priya Shah',email:'priya@example.test'});
    await assert.rejects(attachCandidateResume(client,storage,org,other.record.id,{id:user,email:'hr@example.test'},file),CandidateIdentityReview);
    assert.equal((await db.query<{candidate_id:string}>('select candidate_id from candidate_resume_files where id=$1',[attached.fileId])).rows[0].candidate_id,person.record.candidateId);
  }finally{await db.close();}
});
