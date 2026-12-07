import * as XLSX from 'xlsx';
import {z} from 'zod';
import type {SupabaseClient} from '@supabase/supabase-js';
import {CandidateActionError} from './records';
import {allRows} from './paged-rows';
export const JOINING_FIELDS=['fullName','email','phone','department','designation','location','joiningDate','annualCtc','blank'] as const;
export const JoiningColumns=z.array(z.object({header:z.string().trim().min(1).max(200),field:z.enum(JOINING_FIELDS)})).min(1).max(100).refine(c=>new Set(c.map(x=>x.header)).size===c.length,'Use unique column headings');
export function fileRows(bytes:Uint8Array){
 if(bytes.length>4*1024*1024)throw new CandidateActionError(413,'Use a file smaller than 4 MB.');
 try{const book=XLSX.read(bytes,{type:'array',raw:true});const rows=XLSX.utils.sheet_to_json<unknown[]>(book.Sheets[book.SheetNames[0]],{header:1,defval:'',raw:false});if(rows.length>50001)throw new Error('Too many rows');return rows;}catch{throw new CandidateActionError(400,'Use a readable CSV or Excel file with up to 50,000 rows.');}
}
export function parseEmployeeMaster(bytes:Uint8Array){
 const rows=fileRows(bytes),headers=(rows.shift()??[]).map(h=>String(h).trim().toLowerCase().replace(/[^a-z]/g,''));
 const aliases:Record<string,string[]>={full_name:['fullname','name','employeename'],email:['email','emailid','workemail'],department:['department','departmentname'],designation:['designation','jobtitle'],location:['location','city'],manager_email:['manageremail','reportingmanageremail']};
 const index=Object.fromEntries(Object.entries(aliases).map(([key,names])=>[key,headers.findIndex(h=>names.includes(h))]));
 if(index.email<0||index.full_name<0)throw new CandidateActionError(400,'The master file needs Employee name and Email columns. Optional: Department, Designation, Location, Manager email.');
 const seen=new Set<string>();return rows.filter(r=>r.some(v=>String(v).trim())).map((r,i)=>{
 const row=Object.fromEntries(Object.entries(index).map(([key,n])=>[key,n<0?null:String(r[n]??'').trim()||null]));
 const email=String(row.email??'').toLowerCase();if(!z.email().safeParse(email).success||!row.full_name||String(row.full_name).length>200||Object.values(row).some(v=>v&&v.length>200)||row.manager_email&&!z.email().safeParse(row.manager_email).success)throw new CandidateActionError(400,`Check name, email, and field lengths in row ${i+2}.`);
 if(seen.has(email))throw new CandidateActionError(400,`Duplicate email in row ${i+2}.`);seen.add(email);return {...row,email};
 });
}
export async function importEmployeeMaster(client:SupabaseClient,orgId:string,bytes:Uint8Array){
 const rows=parseEmployeeMaster(bytes);if(!rows.length)throw new CandidateActionError(400,'No employees found.');
 for(let i=0;i<rows.length;i+=500){const r=await client.from('recruitment_employee_master').upsert(rows.slice(i,i+500).map(row=>({...row,organization_id:orgId,imported_at:new Date().toISOString()})),{onConflict:'organization_id,email'});if(r.error)throw r.error;}
 return rows.length;
}
export async function joiningRows(client:SupabaseClient,orgId:string){
 const config=await client.from('recruitment_integration_config').select('joining_columns').eq('organization_id',orgId).maybeSingle();if(config.error)throw config.error;
 const columns=JoiningColumns.safeParse(config.data?.joining_columns);if(!columns.success)throw new CandidateActionError(409,'Upload and map the Qandle joining import template first.');
 const offers=await allRows<{candidate_id:string;position_id:string|null;joining_date:string|null;proposed_ctc:number}>((a,b)=>client.from('recruitment_offers').select('id,candidate_id,position_id,joining_date,proposed_ctc').eq('organization_id',orgId).eq('status','joined').order('id').range(a,b));
 const result:unknown[][]=[columns.data.map(c=>c.header)];
 for(const offer of offers){
 const [person,position]=await Promise.all([client.from('candidates').select('full_name,email,phone,removed_at').eq('organization_id',orgId).eq('id',offer.candidate_id).maybeSingle(),offer.position_id?client.from('candidate_positions').select('title,department,location').eq('organization_id',orgId).eq('id',offer.position_id).maybeSingle():Promise.resolve({data:null,error:null})]);
 if(person.error||position.error)throw person.error??position.error;if(!person.data||person.data.removed_at)continue;
 const values={fullName:person.data.full_name,email:person.data.email,phone:person.data.phone,department:position.data?.department,designation:position.data?.title,location:position.data?.location,joiningDate:offer.joining_date,annualCtc:offer.proposed_ctc,blank:''};result.push(columns.data.map(c=>values[c.field]??''));
 }
 return result;
}
