import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {after,before,it} from 'node:test';
import * as XLSX from 'xlsx';
import {freshDb} from './db-stub';
import {pgliteSupabase} from './pglite-supabase';
import {parseSheet} from '../../backend/lib/candidates/parse-sheet';
import {createRecord,getRecord,refreshSearchText,updateRecord} from '../../backend/lib/candidates/records';
import {importSheet,type SheetRowDb} from '../../backend/lib/candidates/import';
import {getEnrichment,reviewProfileValue} from '../../backend/lib/candidates/enrichment';
import {listActions} from '../../backend/lib/candidates/actions';
import {boundedResume,driveFileId,processSourceResumes} from '../../backend/lib/candidates/source-resumes';
import {processResumeExtraction} from '../../backend/lib/candidates/resume-extract';
import {linkUnmatched} from '../../backend/lib/candidates/resume-text';
import type {MailStorage} from '../../backend/lib/candidates/resume-mail';
import {mapIngestionColumns,cleanIngestionRows} from '../../backend/lib/candidates/ingestion-ai';
import {applyIngestionCorrections} from '../../backend/lib/candidates/ingestion-review';
import {scopes} from '../../backend/lib/candidates/provider-connections';

const org=randomUUID(),other=randomUUID(),user=randomUUID();
let db:Awaited<ReturnType<typeof freshDb>>,client:ReturnType<typeof pgliteSupabase>;
const workbook=(rows:unknown[][])=>{const wb=XLSX.utils.book_new();XLSX.utils.book_append_sheet(wb,XLSX.utils.aoa_to_sheet(rows),'Applications');return new Uint8Array(XLSX.write(wb,{type:'array',bookType:'xlsx'}));};
const headers=['Timestamp','Email address','Name','Email','Phone number','Date of Birth','Which position are you applying for?','If others,Please be specific.','Education Qualification','Years of Experience','Notice period','Your Current Location?','Are you Comfortable working 10:00 to 07:00?','Please mention the reason for your Job change?','What is your current monthly take home salary?','What is your Expected take home salary?','Source','Submit your Resume here','Relevant Years of Experience','Current Company Name','Preferred Job Location','Current Designation?','What is your Expected take home salary?','LinkedIn Profile / Portfolio Link','What is your expected monthly take home salary?','Candidate Consent & Declaration','Remark','Extra screening feedback'];
const response=['15/10/2026 01:48:21','account@example.test','Test Candidate','candidate@example.test','9876543210','19/06/2001','Others','Facility Manager','Masters','1.6','Immediate','Mumbai','Yes','Career growth','5LPA','','LinkedIn','https://drive.google.com/open?id=abcdefghijklmnopqrst', '2','Company','Pune','Supervisor','','https://www.linkedin.com/in/test','50k - 60k','Original declaration','Screening done','Good facilities experience'];
before(async()=>{db=await freshDb();client=pgliteSupabase(db);await db.query('insert into organizations(id) values($1),($2)',[org,other]);await db.query('insert into auth.users(id) values($1)',[user]);await db.query("insert into users(id,full_name) values($1,'Recruiter')",[user]);await db.query("insert into organization_memberships(organization_id,user_id,role) values($1,$2,'hr')",[org,user]);});
after(async()=>{await db.close();});

it('reads all form columns, repeated salaries and headers without guessing annual pay or decimal experience',()=>{
  const parsed=parseSheet(workbook([headers,response,[],headers,response]),'forms.xlsx');assert.equal(parsed.rows.length,2);
  const row=parsed.rows[0];assert.equal(row.clean?.email,'candidate@example.test');assert.equal(row.clean?.role,'Facility Manager');
  assert.equal(row.clean?.currentInhand,null);assert.equal(row.clean?.expectedInhand,null);assert.equal(row.clean?.totalExpMonths,null);assert.equal(row.clean?.noticePeriodDays,0);
  assert.equal(row.clean?.customFields?.expectedInhandMin,50000);assert.equal(row.clean?.customFields?.expectedInhandMax,60000);assert.equal(row.clean?.customFields?.currentInhandAnnualPay,500000);
  assert.equal(row.clean?.customFields?.formAccountEmail,'account@example.test');assert.equal(row.clean?.customFields?.educationQualification,'Masters');
  assert.ok(parsed.columns?.some(c=>c.header==='What is your Expected take home salary? [2]'));assert.equal(Object.keys(row.clean!.customFields!).filter(k=>k.startsWith('Original:')).length,response.filter(Boolean).length);
  assert.match(row.clean!.remark!,/Good facilities experience/);assert.ok(row.issues.some(i=>i.includes('ambiguous')||i.includes('decimal')));
});
it('fills missing profile values across applications, protects existing values and appends remarks once per source',async()=>{
  const {record}=await createRecord(client,org,user,{fullName:'Shared Candidate',email:'shared@example.test',customFields:{certification:'PMP'},remark:'Manual note'});
  const parsed=parseSheet(workbook([['Name','Email','Current inhad','Notice period','Feedback','Work preference'],['Shared Candidate','shared@example.test','42k','30 Days','Tracker feedback','Mumbai only']]),'tracker.xlsx');
  const imported=await importSheet(client,{orgId:org,userId:user,userEmail:null,fileName:'tracker.xlsx',parsed,mode:'new',existing:null});
  let profile=await getRecord(client,org,record.id);assert.equal(profile.currentInhand,42000);assert.equal(profile.noticePeriodDays,30);
  assert.equal(profile.customFields?.certification,'PMP');assert.equal(profile.customFields?.['Original: Work preference'],'Mumbai only');
  assert.equal((await db.query('select id from candidates where organization_id=$1 and email=$2',[org,'shared@example.test'])).rows.length,1);
  const again=parseSheet(workbook([['Name','Email','Current inhad','Notice period','Feedback','Work preference'],['Shared Candidate','shared@example.test','55k','45 Days','Tracker feedback','Mumbai only']]),'tracker.xlsx');
  await importSheet(client,{orgId:org,userId:user,userEmail:null,fileName:'tracker.xlsx',parsed:again,mode:'merge',existing:(await db.query<SheetRowDb>('select * from candidate_sheets where id=$1',[imported.sheetId])).rows[0]});
  profile=await getRecord(client,org,record.id);assert.equal(profile.currentInhand,42000);assert.equal(profile.noticePeriodDays,30);
  const data=await getEnrichment(client,org,record.id);assert.ok(data.conflicts.some(c=>c.field==='current_inhand'&&c.value===55000));
  const notes=(await listActions(client,org,record.candidateId)).filter(a=>a.action==='remark'&&a.remark==='Tracker feedback');assert.equal(notes.length,1);
  assert.ok((await listActions(client,org,record.candidateId)).some(a=>a.remark==='Manual note'));
  await refreshSearchText(client,org,[record.candidateId]);
  assert.ok((await db.query<{lookup_text:string}>('select lookup_text from candidate_filter_records where id=$1',[record.id])).rows[0].lookup_text.includes('Mumbai only'));
  await assert.rejects(getEnrichment(client,other,record.id),/no longer/);
  const conflict=data.conflicts.find(c=>c.field==='current_inhand'&&c.value===55000)!;
  await assert.rejects(reviewProfileValue(client,org,user,record.id,{id:conflict.id,expected:41000,accept:true}),/changed/);
  await reviewProfileValue(client,org,user,record.id,{id:conflict.id,expected:42000,accept:true});assert.equal((await getRecord(client,org,record.id)).currentInhand,55000);
  await assert.rejects(reviewProfileValue(client,org,user,record.id,{id:conflict.id,expected:42000,accept:true}),/reviewed/);
});
it('queues linked resumes idempotently and rejects arbitrary hosts and oversized/HTML downloads',async()=>{
  const {record}=await createRecord(client,org,user,{fullName:'Resume Candidate',email:'resume@example.test',customFields:{resumeLinks:'https://drive.google.com/open?id=abcdefghijklmnopqrst'}});
  const job=(await db.query<{url:string}>('select url from candidate_source_resumes where candidate_id=$1',[record.candidateId])).rows;assert.equal(job.length,1);
  assert.equal(driveFileId(job[0].url),'abcdefghijklmnopqrst');assert.equal(driveFileId('https://drive.google.com.evil.test/file/d/abcdefghijklmnopqrst/view'),null);assert.equal(driveFileId('http://127.0.0.1/secret'),null);
  await assert.rejects(boundedResume(new Response('<html>Sign in</html>',{headers:{'content-type':'text/html'}})),/sign-in/);
  await assert.rejects(boundedResume(new Response('x',{headers:{'content-length':String(16*1024*1024)}})),/15 MB/);
  assert.equal((await boundedResume(new Response('%PDF-1.7 fake'))).toString(),'%PDF-1.7 fake');
  assert.equal(scopes('google_drive'),'https://www.googleapis.com/auth/drive.readonly');assert.ok(!scopes('google_calendar').includes('drive'));
});
it('validates AI mapping and cleanup against original cells, caches proposals and lets HR correct ambiguous fields',async()=>{
  const map=await mapIngestionColumns(['Your work town'],{},async()=>({model:'test',text:'{"columns":[{"header":"Your work town","field":"location"},{"header":"invented","field":"email"}]}'}));assert.deepEqual(map,{'Your work town':'location'});
  const parsed=parseSheet(workbook([['Name','Email','Total Exp','Expected Inhand'],['An Example','ai@example.test','1.6','5LPA']]),'ai.xlsx');let calls=0;
  const caller=async()=>{calls++;return {model:'test',text:'{"rows":[{"id":"0","changes":[{"field":"totalExpMonths","value":"18","evidence":"1.6"},{"field":"expectedInhand","value":"41667","evidence":"5LPA"}]}]}'};};
  await cleanIngestionRows(client,org,parsed.rows,caller);assert.equal(parsed.rows[0].clean?.totalExpMonths,null);assert.equal(parsed.rows[0].clean?.expectedInhand,null);
  await cleanIngestionRows(client,org,parsed.rows,caller);assert.equal(calls,1);
  applyIngestionCorrections(parsed.rows,{2:{fullName:'An Example',email:'ai@example.test',totalExpMonths:18}});assert.equal(parsed.rows[0].clean?.totalExpMonths,18);assert.equal(parsed.rows[0].raw['Total Exp'],'1.6');
});
it('stores linked resumes, verifies their identity before attachment, enriches salary and protects explicit HR corrections',async()=>{
  await db.query("update candidate_source_resumes set state='failed' where organization_id=$1",[org]);
  const {record}=await createRecord(client,org,user,{fullName:'Linked Candidate',email:'linked@example.test',customFields:{resumeLinks:'https://drive.google.com/open?id=linkedabcdefghijklmnop'}});
  const objects=new Map<string,Buffer>();
  const storage={createSignedUploadUrl:async(path:string)=>({data:{signedUrl:`https://storage.test/${path}`,token:'test',path},error:null}),upload:async(path:string,bytes:Buffer)=>{objects.set(path,bytes);return{error:null};},list:async(prefix:string)=>({data:[...objects].filter(([path])=>path.startsWith(prefix+'/')).map(([path,bytes])=>({name:path.slice(prefix.length+1),metadata:{size:bytes.length}})),error:null})} as unknown as MailStorage;
  await processSourceResumes(client,org,1,{storage,download:async()=>({name:'linked.pdf',bytes:Buffer.from('%PDF linked resume fixture')})});
  const file=(await db.query<{id:string;candidate_id:string|null;source_candidate_id:string}>('select id,candidate_id,source_candidate_id from candidate_resume_files where source_candidate_id=$1',[record.candidateId])).rows[0];
  assert.ok(file);assert.equal(file.candidate_id,null);assert.equal(await linkUnmatched(client,org),0);
  const line='Current take-home: 38k per month';
  await db.query("update candidate_resume_files set text_status='ready',resume_text=$2,emails=array['linked@example.test'],phones='{}' where id=$1",[file.id,`Linked Candidate\nlinked@example.test\n${line}\nFacilities management experience`]);
  const answer={fullName:'Linked Candidate',currentCompany:'A Company',currentDesignation:'Supervisor',location:'Mumbai',totalExperienceMonths:24,industry:'Facilities',skills:['Operations'],education:{ug:null,pg:null,ppg:null,institute:null,educationType:null,degreeYear:null},pastCompanies:[],preferredLocations:[],careerBreak:null,defenceBackground:null,summary:'Facilities operations experience.',additionalFields:[{field:'Current take-home',value:'38k per month',evidence:line}]};
  const result=await processResumeExtraction(client,org,{caller:async()=>({model:'test',text:JSON.stringify(answer)})});assert.equal(result.created,0);assert.equal(result.done,1);
  assert.equal((await getRecord(client,org,record.id)).currentInhand,38000);
  assert.equal((await db.query<{candidate_id:string}>('select candidate_id from candidate_resume_files where id=$1',[file.id])).rows[0].candidate_id,record.candidateId);
  await updateRecord(client,org,user,record.id,{currentInhand:null});
  await createRecord(client,org,user,{fullName:'Linked Candidate',email:'linked@example.test',currentInhand:50000});
  assert.equal((await getRecord(client,org,record.id)).currentInhand,null,'a value explicitly cleared by HR is not silently restored');
  const conflicts=await getEnrichment(client,org,record.id);assert.ok(conflicts.conflicts.some(c=>c.field==='current_inhand'&&c.value===50000));
  const wrong=await createRecord(client,org,user,{fullName:'Different Candidate',email:'different@example.test',customFields:{resumeLinks:'https://drive.google.com/open?id=linkedabcdefghijklmnop'}});
  await processSourceResumes(client,org,1,{storage,download:async()=>({name:'linked.pdf',bytes:Buffer.from('%PDF linked resume fixture')})});
  const job=(await db.query<{state:string;error:string}>('select state,error from candidate_source_resumes where candidate_id=$1',[wrong.record.candidateId])).rows[0];assert.equal(job.state,'failed');assert.match(job.error,/another profile/);
});
it('keeps the stored profile search text in step with every added, changed and removed value',async()=>{
  // Owner 2026-12-16: lookup_text reads candidate_profile_text instead of re-joining every value on each search.
  const {record}=await createRecord(client,org,user,{fullName:'Cache Candidate',email:'cache@example.test'});
  const text=async()=>(await db.query<{lookup_text:string}>('select lookup_text from candidate_filter_records where id=$1',[record.id])).rows[0].lookup_text;
  const add=(field:string,value:string)=>db.query("insert into candidate_profile_values(organization_id,candidate_id,field,value,source,source_ref,value_hash,state) values($1,$2,$3,to_jsonb($4::text),'sheet','t',md5($4),'accepted')",[org,record.candidateId,field,value]);
  await add('skill','Chiller maintenance');await add('skill','BMS operation');
  assert.ok((await text()).includes('Chiller maintenance'));assert.ok((await text()).includes('BMS operation'));
  await db.query("update candidate_profile_values set value=to_jsonb('HVAC audits'::text) where candidate_id=$1 and value=to_jsonb('BMS operation'::text)",[record.candidateId]);
  assert.ok((await text()).includes('HVAC audits'));assert.ok(!(await text()).includes('BMS operation'));
  await db.query('delete from candidate_profile_values where candidate_id=$1',[record.candidateId]);
  assert.ok(!(await text()).includes('Chiller maintenance'));
  assert.equal((await db.query('select 1 from candidate_profile_text where candidate_id=$1',[record.candidateId])).rows.length,0);
  const stale=await db.query<{n:number}>(`select count(*)::int n from candidate_profile_text t full join (select organization_id,candidate_id,string_agg(value::text,' ' order by id) body from candidate_profile_values group by 1,2) v using(organization_id,candidate_id) where t.body is distinct from v.body`);
  assert.equal(stale.rows[0].n,0);
});
it('safely reruns enrichment migration and keeps source values private',async()=>{
  await db.exec('create role service_role');await db.exec(readFileSync('supabase/migrations/20261129000016_candidate_enrichment.sql','utf8'));
  await db.exec('set role authenticated');try{await assert.rejects(db.query('select * from candidate_profile_values'),/permission denied/);await assert.rejects(db.query('select * from candidate_source_resumes'),/permission denied/);}finally{await db.exec('reset role');}
});
