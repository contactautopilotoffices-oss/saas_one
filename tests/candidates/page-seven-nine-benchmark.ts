import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { freshDb } from './db-stub';
import { pgliteSupabase } from './pglite-supabase';
import { filterRecords, parseFilters } from '../../backend/lib/candidates/filter-search';

async function main(){
  const db=await freshDb();const org='11111111-1111-4111-8111-111111111111';
  const measurements:unknown[]=[];
  try{
    await db.query('insert into organizations(id) values ($1)',[org]);
    const client=pgliteSupabase(db);
    let previous=0;
    for(const size of [3000,50000]){
      await db.query(`insert into candidates(id,organization_id,full_name,email,email_key,current_designation,expected_ctc,last_contacted_at)
        select md5('person-'||i)::uuid,$1,'Candidate '||i,'person'||i||'@test.invalid','person'||i||'@test.invalid',case when i%2=0 then 'Lead' else 'Executive' end,600000+(i%20)*100000,now()-(i%365)*interval '1 day'
        from generate_series($2::int,$3::int) i`,[org,previous+1,size]);
      await db.query(`insert into candidate_applications(organization_id,candidate_id,role,candidate_source,search_text,status,remark)
        select $1,md5('person-'||i)::uuid,case when i%2=0 then 'Engineer' else 'Sales' end,'Portal','engineer property operations','new','operations' from generate_series($2::int,$3::int) i`,[org,previous+1,size]);
      await db.exec('analyze candidates; analyze candidate_applications');
      for(const [name,filters] of Object.entries({default:{},combined:{roles:['Engineer'],sources:['Portal'],salaryType:'ctc',salaryBasis:'expected',salaryUnit:'year',salaryMin:8,salaryMax:20,notContactedDays:180},keyword:{keywords:[{text:'operations',required:true}]}})){
        const times:number[]=[];let matched=0;
        for(let run=0;run<3;run++){
          const start=performance.now();const result=await filterRecords(client,org,parseFilters(filters),1,25);times.push(Math.round(performance.now()-start));matched=result.total;
          assert.ok(result.records.length>0);assert.ok(result.records.length<=25);
        }
        measurements.push({records:size,query:name,milliseconds:times,matched});
      }
      previous=size;
    }
    writeFileSync('docs/RECRUITMENT_SEARCH_BENCHMARK_2026-11-29.json',JSON.stringify({environment:'Local PGlite PostgreSQL engine; business search function with real migrations and synthetic records. Excludes network, hosted database contention, and browser rendering.',measurements},null,2)+'\n');
    console.log(JSON.stringify(measurements));
  }finally{await db.close();}
}
void main();
