/**
 * Owner 2026-12-15: any sheet layout imports without setup. Internship form columns, model column matches (cached,
 * never doubling a field), role naming (checked, cached) and the bulk "role sourced for" change.
 */
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {after,before,it} from 'node:test';
import * as XLSX from 'xlsx';
import {freshDb} from './db-stub';
import {pgliteSupabase} from './pglite-supabase';
import {parseSheet} from '../../backend/lib/candidates/parse-sheet';
import {acceptRoleTitle,layoutKey,suggestColumns,suggestRoles} from '../../backend/lib/candidates/ingestion-ai';
import {createRecord,getRecord} from '../../backend/lib/candidates/records';
import {listActions,setRoleForRecords} from '../../backend/lib/candidates/actions';
import type {JsonCaller} from '../../backend/lib/candidates/models';

const org=randomUUID(),user=randomUUID();
let db:Awaited<ReturnType<typeof freshDb>>,client:ReturnType<typeof pgliteSupabase>;
const workbook=(rows:unknown[][])=>{const wb=XLSX.utils.book_new();XLSX.utils.book_append_sheet(wb,XLSX.utils.aoa_to_sheet(rows),'Form Responses 1');return new Uint8Array(XLSX.write(wb,{type:'array',bookType:'xlsx'}));};
before(async()=>{db=await freshDb();client=pgliteSupabase(db);await db.query('insert into organizations(id) values($1)',[org]);await db.query('insert into auth.users(id) values($1)',[user]);await db.query("insert into users(id,full_name) values($1,'Recruiter')",[user]);await db.query("insert into organization_memberships(organization_id,user_id,role) values($1,$2,'hr')",[org,user]);});
after(async()=>{await db.close();});

// The internship application form's own columns (owner's sheet, 2026-12-15).
const headers=['Timestamp','Email address','Full Name','Contact Number','Current Location','College / University Name','Course / Degree & Specialization','What is your current academic status?','Year of Graduation Completion','Which department would you like to intern with?','Why are you interested in the department you selected and why we should hire you for that role?','What type of internship you want to apply ?','Are you comfortable working from office, 6 days a week? 2nd Sat Off','Are you immediately available to join ?','This is a minimum 6-month full-time internship. Are you comfortable committing to the complete internship duration?','The internship stipend will be ₹15,000–₹20,000 per month, depending on the role and candidate profile. Are you comfortable with this?','Have you completed any previous internship, freelance assignment, college project, or live project relevant to the role?','Which tools are you comfortable using?','Rate your communication skills.','LinkedIn Profile URL.','Upload your updated Resume/CV.','Rejected'];
const rejected=['9/8/2026 17:35:45','ameen@example.test','Test Ameen','9158977866','Worli, Mumbai','HSNC University','BMS','Pursuing earlier year of graduation','2028','Marketing','I am a creative person','Full Time (9 Hrs)','Yes','Yes','Yes','Yes','Yes','ChatGPT, Excel','4','https://www.linkedin.com/in/test-ameen','https://drive.google.com/open?id=1gNYHyt6VBoUdjSDYCGbz31cl5JR4thzV','Resume rejected by Nirupam'];
const open=['10/4/2026 11:49:30','harsh@example.test','Test Harsh','9767000335','Girgaon','Jai Hind College','BBA','Pursuing earlier year of graduation','Not graduated yet','Sales','I like sales','Part Time (6 Hrs)','Yes','No','Yes','Yes','No','Canva','5','','',''];

it('reads the internship form: email, department as role, resume link, rejection and course', ()=>{
  const parsed=parseSheet(workbook([headers,rejected,open]),'Internship responses.xlsx');
  assert.equal(parsed.rows.length,2);
  const [a,b]=parsed.rows.map(r=>r.clean!);
  assert.equal(a.email,'ameen@example.test');assert.equal(a.phone,'9158977866');assert.equal(a.role,'Marketing');
  assert.equal(a.status,'rejected');assert.match(a.remark!,/Resume rejected by Nirupam/);
  assert.equal(a.customFields?.resumeLinks,'https://drive.google.com/open?id=1gNYHyt6VBoUdjSDYCGbz31cl5JR4thzV');
  assert.equal(a.customFields?.educationQualification,'BMS');assert.equal(a.customFields?.workSchedule,'Yes');
  assert.equal(b.role,'Sales');assert.equal(b.status,'new');assert.equal(b.email,'harsh@example.test');
  // The stipend question is a yes/no answer, never read as a salary; the "why" answer is not a role.
  assert.equal(a.currentInhand,null);assert.equal(a.expectedInhand,null);
  assert.ok(!parsed.rows.some(r=>r.issues.some(i=>/conflicting/i.test(i))));
  const mapped=new Map((parsed.columns??[]).map(c=>[c.header,c.field]));
  assert.equal(mapped.get('Why are you interested in the department you selected and why we should hire you for that role?'),null);
  assert.equal(mapped.get('Which tools are you comfortable using?'),null);
});

it('keeps the form account email as a detail when the form asks for an email separately', ()=>{
  const parsed=parseSheet(workbook([['Timestamp','Email address','Name','Email','Phone'],['1/2/2026 10:00:00','login@example.test','Separate Email','own@example.test','9876543210']]),'separate.xlsx');
  assert.equal(parsed.rows[0].clean?.email,'own@example.test');assert.equal(parsed.rows[0].clean?.customFields?.formAccountEmail,'login@example.test');
});

it('matches unknown columns once per layout and never doubles a field the sheet already fills', async ()=>{
  const parsed=parseSheet(workbook([headers,rejected,open]),'Internship responses.xlsx');
  const key=layoutKey((parsed.columns??[]).map(c=>c.header));
  let calls=0;let sent='';
  const caller:JsonCaller=async req=>{calls+=1;sent=req.user;return {model:'test',text:JSON.stringify({columns:[
    {header:'College / University Name',field:'educationQualification'},
    {header:'Year of Graduation Completion',field:'certifications'},
  ]})};};
  const first=await suggestColumns(client,org,parsed,{},null,key,caller);
  assert.equal(calls,1);
  assert.doesNotMatch(sent,/ameen@example\.test|9158977866/);
  assert.equal(first.mapping['College / University Name'],undefined,'education is already filled by the course column');
  assert.equal(first.mapping['Year of Graduation Completion'],'certifications');
  const again=await suggestColumns(client,org,parsed,{},null,key,caller);
  assert.equal(calls,1,'cached per layout');assert.deepEqual(again,first);
  const remembered=await suggestColumns(client,org,parsed,{},{mapping:{'Year of Graduation Completion':null},splits:{},roles:{}},key,caller);
  assert.equal(remembered.mapping['Year of Graduation Completion'],null,"HR's remembered choice wins over the model");
});

it('accepts a role name only when it is the answer with a level added, or a matching open position', ()=>{
  assert.equal(acceptRoleTitle('Marketing','Marketing Intern',[]),'Marketing Intern');
  assert.equal(acceptRoleTitle('Marketing','Sales Intern',[]),null);
  assert.equal(acceptRoleTitle('Marketing','Marketing and Brand Strategy Lead Role',[]),null);
  assert.equal(acceptRoleTitle('Mktg','marketing intern',['Marketing Intern']),null);
  assert.equal(acceptRoleTitle('marketing','marketing intern',['Marketing Intern']),'Marketing Intern');
  assert.equal(acceptRoleTitle('BD','Business Development',['Business Development']),'Business Development');
  assert.equal(acceptRoleTitle('Sales','Marketing Intern',['Marketing Intern']),null);
});

it('names roles from the form, keeps open positions exact, caches and keeps unsure answers', async ()=>{
  let calls=0;
  const caller:JsonCaller=async()=>{calls+=1;return {model:'test',text:JSON.stringify({roles:[{answer:'Marketing',title:'Marketing Intern'},{answer:'Sales',title:'Chief Revenue Officer'}]})};};
  const roles=await suggestRoles(client,org,['Marketing','Sales','hr intern'],headers,['HR Intern'],caller);
  assert.deepEqual(roles,{Marketing:'Marketing Intern','hr intern':'HR Intern'});
  const again=await suggestRoles(client,org,['Marketing','Sales'],headers,['HR Intern'],caller);
  assert.equal(calls,1);assert.deepEqual(again,{Marketing:'Marketing Intern'});
  const offline=await suggestRoles(client,org,['Finance'],headers,['HR Intern'],caller,false);
  assert.deepEqual(offline,{},'approval never asks the model');assert.equal(calls,1);
});

it('sets one role on many records with history, and reports the ones that fail', async ()=>{
  const by={id:user,name:'Recruiter'};
  const a=(await createRecord(client,org,user,{fullName:'Bulk One',phone:'9811111111',role:'Marketing'})).record;
  const b=(await createRecord(client,org,user,{fullName:'Bulk Two',phone:'9822222222'})).record;
  const result=await setRoleForRecords(client,org,by,[a.id,b.id,randomUUID()],'Marketing Intern');
  assert.equal(result.changed,2);assert.equal(result.failed.length,1);
  assert.equal((await getRecord(client,org,a.id)).role,'Marketing Intern');assert.equal((await getRecord(client,org,b.id)).role,'Marketing Intern');
  assert.ok((await listActions(client,org,a.candidateId)).some(x=>x.action==='field_edit'));
  await assert.rejects(setRoleForRecords(client,org,by,[a.id],'  '),/Type a role/);
});

it('approves exactly what the preview showed, with role names, and remembers the layout', async ()=>{
  const {reviewSheet}=await import('../../backend/lib/candidates/import-review');
  const {importSheet}=await import('../../backend/lib/candidates/import');
  const bytes=workbook([headers,rejected,open]);
  const base={orgId:org,userId:user,bytes,fileName:'Internship batch.xlsx',headerRow:0,options:{mode:'new'}};
  const first=await reviewSheet(client,{...base,mapping:{}});
  assert.ok(first.preview);
  const p=first.preview;
  assert.deepEqual(p.roles.map(r=>r.value).sort(),['Marketing','Sales']);
  assert.ok(p.warnings.some(w=>/No open position yet/.test(w)));
  // HR renames one role in the preview and refreshes; approval sends back the preview's own choices.
  const roles={...p.roleMap,Marketing:'Marketing Intern'};
  const refreshed=await reviewSheet(client,{...base,mapping:p.mapping,roles,roleForAll:''});
  const q=refreshed.preview!;
  assert.equal(q.roles.find(r=>r.value==='Marketing')?.title,'Marketing Intern');
  const approved=await reviewSheet(client,{...base,mapping:q.mapping,roles:q.roleMap,roleForAll:q.roleForAll??'',reviewId:q.reviewId});
  assert.equal(approved.parsed.rows.find(r=>r.clean?.fullName==='Test Ameen')?.clean?.role,'Marketing Intern');
  await importSheet(client,{orgId:org,userId:user,userEmail:null,fileName:base.fileName,parsed:approved.parsed,mode:'new',existing:null,expectedPlanHash:approved.planHash});
  await client.from('candidate_import_reviews').update({status:'applied'}).eq('id',approved.reviewId);
  const ameen=(await db.query<{role:string;status:string}>("select a.role,a.status from candidate_applications a join candidates c on c.id=a.candidate_id where c.full_name='Test Ameen'")).rows[0];
  assert.equal(ameen.role,'Marketing Intern');assert.equal(ameen.status,'rejected');
  // The next sheet from the same form: the approved role names come back without asking.
  const next=await reviewSheet(client,{...base,fileName:'Internship batch 2.xlsx',mapping:{}});
  assert.equal(next.preview?.remembered,true);
  assert.equal(next.preview?.roles.find(r=>r.value==='Marketing')?.title,'Marketing Intern');
  // One role for every row.
  const all=await reviewSheet(client,{...base,fileName:'Internship batch 3.xlsx',mapping:{},roleForAll:'Summer Intern'});
  assert.ok(all.preview?.roles.every(r=>r.title==='Summer Intern'));
});

// Owner 2026-12-15: an agency report with two facts per cell (owner's consolidated report layout).
const reportHeaders=['Candidate Name','Role Applied','Source','Email','Phone','Current Org / Designation','CTC / Expected','Notice','Received'];
const reportRows=[
  ['Report One','Operation Assistant manager','Agency – Focus Management','one@example.test','8851991385','Skytex Co-works Pvt. Ltd. / Admin Manager','45000 / 55000','15 Days','19-Nov-2026'],
  ['Report Two','Assistant Manager (BD)','Agency – Pratyarth Services','two@example.test','9717190140','Star Estate / Assistant Manager','4.5 LPA / 5.5 LPA','immediate','14-Nov-2026'],
  ['Report Three','Technical Executive','Indeed','three@example.test','8124698649','OCS Group / BMS Engineer','36000 / 50000','30 days','25-Nov-2026'],
  ['Report Four','Graphic Designer','Referral','four@example.test','9850901091','Pezzano Enterprises / Graphic Designer','40k / 60k','1 month','01-Dec-2026'],
];

it('cuts a two-fact column at the separator, reading LPA parts as annual CTC', ()=>{
  const parsed=parseSheet(workbook([reportHeaders,...reportRows]),'report.xlsx',{'Role Applied':'role','Received':'sourcingDate'},0,{
    'Current Org / Designation':{separator:'/',fields:['currentOrganization','currentDesignation']},
    'CTC / Expected':{separator:'/',fields:['currentInhand','expectedInhand']},
  });
  const [a,b,,d]=parsed.rows.map(r=>r.clean!);
  assert.equal(a.currentOrganization,'Skytex Co-works Pvt. Ltd.');assert.equal(a.currentDesignation,'Admin Manager');
  assert.equal(a.currentInhand,45000);assert.equal(a.expectedInhand,55000);assert.equal(a.role,'Operation Assistant manager');assert.equal(a.sourcingDate,'2026-11-19');
  assert.equal(b.currentAnnualCtc,450000);assert.equal(b.expectedAnnualCtc,550000);assert.equal(b.currentInhand,null);
  assert.equal(d.currentInhand,40000);assert.equal(d.expectedInhand,60000);
  assert.ok(!parsed.rows.some(r=>r.issues.some(i=>/CTC|annual|Conflicting/i.test(i)&&!i.startsWith('Fixed: '))),JSON.stringify(parsed.rows.map(r=>r.issues)));
  assert.equal(parsed.rows[0].raw['CTC / Expected'],'45000 / 55000','the original cell is kept');
  assert.deepEqual(parsed.columns?.find(c=>c.header==='CTC / Expected')?.split?.fields,['currentInhand','expectedInhand']);
});

it('the model can propose splits; a wrong match is dropped before HR sees it', async ()=>{
  const {reviewSheet}=await import('../../backend/lib/candidates/import-review');
  const bytes=workbook([reportHeaders,...reportRows]);
  const first=parseSheet(bytes,'agency.xlsx');
  const key=layoutKey((first.columns??[]).map(c=>c.header));
  // The model's (cached) answer: two good splits, a good role match, and a wrong one (the notice is not a remark... a date).
  let calls=0;
  const caller:JsonCaller=async()=>{calls+=1;return {model:'test',text:JSON.stringify({
    columns:[{header:'Role Applied',field:'role'},{header:'Received',field:'dateOfBirth'}],
    splits:[{header:'Current Org / Designation',separator:'/',before:'currentOrganization',after:'currentDesignation'},{header:'CTC / Expected',separator:'/',before:'currentInhand',after:'expectedInhand'}],
  })};};
  const suggested=await suggestColumns(client,org,first,{},null,key,caller);
  assert.equal(calls,1);assert.ok(suggested.splits['CTC / Expected']);assert.deepEqual(suggested.fromModel.sort(),['CTC / Expected','Current Org / Designation','Received','Role Applied']);
  // reviewSheet reads the same cached answer, then tries each match on the rows.
  const review=await reviewSheet(client,{orgId:org,userId:user,bytes,fileName:'agency.xlsx',mapping:{},headerRow:0,options:{mode:'new'}});
  const p=review.preview!;
  assert.equal(p.mapping['Role Applied'],'role');
  assert.equal(p.mapping['Received'],null,'a birth date in 2026 breaks every row, so the match is dropped');
  assert.ok(p.warnings.some(w=>/did not fit the data/.test(w)&&/Received/.test(w)));
  assert.ok(p.splits['Current Org / Designation']&&p.splits['CTC / Expected']);
  assert.equal(p.report.flagged,0,JSON.stringify(p.rows.map(r=>r.issues)));
  // Approval sends back the preview's choices and imports the same rows.
  const approved=await reviewSheet(client,{orgId:org,userId:user,bytes,fileName:'agency.xlsx',mapping:p.mapping,splits:p.splits,roles:p.roleMap,roleForAll:p.roleForAll??'',headerRow:0,options:{mode:'new'},reviewId:p.reviewId});
  const one=approved.parsed.rows[0].clean!;
  assert.equal(one.currentDesignation,'Admin Manager');assert.equal(one.expectedInhand,55000);
});

it('reads the candidate tab, not a summary tab placed before it, even with an empty mapping', ()=>{
  const wb=XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb,XLSX.utils.aoa_to_sheet([['Consolidated Candidate Report'],['Profile Segment','Direct email','Total'],['Facility',45,80]]),'Summary');
  XLSX.utils.book_append_sheet(wb,XLSX.utils.aoa_to_sheet([reportHeaders,...reportRows]),'All Candidates');
  const parsed=parseSheet(new Uint8Array(XLSX.write(wb,{type:'array',bookType:'xlsx'})),'two-tabs.xlsx',{},0);
  assert.equal(parsed.worksheet,'All Candidates');assert.equal(parsed.rows.length,4);
});

it('merges role spellings that differ only in capitals', async ()=>{
  const {reviewSheet}=await import('../../backend/lib/candidates/import-review');
  const rows=[['Name','Email','Role Applied'],['Case One','c1@example.test','Operation Assistant manager'],['Case Two','c2@example.test','Operation Assistant Manager'],['Case Three','c3@example.test','Operation Assistant Manager']];
  const p=(await reviewSheet(client,{orgId:org,userId:user,bytes:workbook(rows),fileName:'cases.xlsx',mapping:{'Role Applied':'role'},headerRow:0,options:{mode:'new'}})).preview!;
  assert.deepEqual(p.roleMap,{'Operation Assistant manager':'Operation Assistant Manager','Operation Assistant Manager':'Operation Assistant Manager'});
});

it('matches people in small calls and splits a call that hits the database time limit', async ()=>{
  const {importSheet}=await import('../../backend/lib/candidates/import');
  const rows=[['Candidate Name','Email','Role'],...Array.from({length:30},(_,i)=>[`Timeout Person ${i}`,`timeout${i}@example.test`,'Analyst'])];
  const parsed=parseSheet(workbook(rows),'timeouts.xlsx');
  const sizes:number[]=[];let failed=false;
  const wrapped=new Proxy(client,{get(t,k){if(k!=='rpc')return Reflect.get(t,k);return (fn:string,args:Record<string,unknown>)=>{
    if(fn==='candidate_resolve_profiles'){const n=(args.p_profiles as unknown[]).length;sizes.push(n);if(n>10&&!failed){failed=true;return Promise.resolve({data:null,error:{code:'57014',message:'canceling statement due to statement timeout'}});}}
    return t.rpc(fn,args);};}});
  const res=await importSheet(wrapped as typeof client,{orgId:org,userId:user,userEmail:null,userName:'R',fileName:'timeouts.xlsx',parsed,mode:'new',existing:null,source:null} as never);
  assert.equal(res.newCandidates,30);
  assert.deepEqual(sizes,[25,13,12,5],'25 times out, then 13 and 12, then the last 5');
});

it('sends a person needing identity review to Duplicate review and imports everyone else', async ()=>{
  const {importSheet}=await import('../../backend/lib/candidates/import');
  const rows=[['Candidate Name','Email','Role'],['Held Person','held@example.test','Analyst'],['Kept One','kept1@example.test','Analyst'],['Kept Two','kept2@example.test','Analyst']];
  const parsed=parseSheet(workbook(rows),'held.xlsx');
  const wrapped=new Proxy(client,{get(t,k){if(k!=='rpc')return Reflect.get(t,k);return async (fn:string,args:Record<string,unknown>)=>{
    if(fn!=='candidate_resolve_profiles')return t.rpc(fn,args);
    const profiles=args.p_profiles as {id:string;full_name:string}[];
    const held=profiles.filter(p=>p.full_name==='Held Person');
    const rest=await t.rpc(fn,{...args,p_profiles:profiles.filter(p=>p.full_name!=='Held Person')});
    return {data:[...held.map(p=>({inputId:p.id,reviewId:randomUUID()})),...(rest.data as unknown[])],error:rest.error};};}});
  const res=await importSheet(wrapped as typeof client,{orgId:org,userId:user,userEmail:null,userName:'R',fileName:'held.xlsx',parsed,mode:'new',existing:null,source:null} as never);
  assert.equal(res.heldForReview,1);assert.equal(res.newCandidates,2);assert.equal(res.recordsAdded,2);
  const sheet=await db.query<{status:string}>('select status from candidate_sheets where id=$1',[res.sheetId]);
  assert.equal(sheet.rows[0].status,'ready');
  const held=await db.query<{issues:string[];application_id:string|null}>('select issues,application_id from candidate_sheet_rows where sheet_id=$1 and row_number=2',[res.sheetId]);
  assert.equal(held.rows[0].application_id,null);assert.ok(held.rows[0].issues.some(i=>i.startsWith('Sent to Duplicate review')));
});
