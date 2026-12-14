import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import * as XLSX from 'xlsx';
import {approvalRows,databaseOverviewRows,exportWorkbook} from '../../frontend/components/candidates/export-xlsx';
import type {DirectorItem} from '../../backend/lib/candidates/director';

test('exports only the database summary and filtered approval rows after the audit succeeds',async t=>{
  const folder=await mkdtemp(join(tmpdir(),'recruitment-excel-'));
  const original=process.cwd();
  process.chdir(folder);
  try {
    const audit=t.mock.method(globalThis,'fetch',async()=>Response.json({ok:true}));
    const now=Date.parse('2026-12-01T12:00:00Z');
    const item:DirectorItem={id:'a',kind:'Request',title:'=Example',department:'HR',property:null,owner:'Asha',reason:'New role',
      since:'2026-12-01T09:00:00Z',amount:null,limit:null,hrReview:null};
    const visible=[item,{...item,department:'Sales',owner:'Other'}].filter(i=>i.department==='HR');
    const reports=[['director-approvals.xlsx',approvalRows(visible,now)],['recruitment-database.xlsx',databaseOverviewRows({database:{total:7,addedThisMonth:2}})]] as const;
    for(const [name,rows] of reports){
      await exportWorkbook('org',name,rows,error=>assert.fail(error));
      const book=XLSX.read(await readFile(name)), sheet=book.Sheets.Report;
      assert.deepEqual(XLSX.utils.sheet_to_json(sheet,{header:1,defval:null}),rows);
      const call=audit.mock.calls.at(-1)!;
      assert.equal(call.arguments[0],'/api/candidates/audit');
      assert.deepEqual(JSON.parse(String(call.arguments[1]?.body)),{orgId:'org',action:'export',what:name,count:1});
      if(name.startsWith('director')) {assert.equal(sheet.B2.f,undefined);assert.equal(sheet.E2.v,'Asha');assert.equal(sheet.H2.v,3);}
    }
    audit.mock.mockImplementation(async()=>Response.json({error:'Audit unavailable'},{status:503}));
    let error='';
    await exportWorkbook('org','denied.xlsx',[],m=>{error=m;});
    assert.equal(error,'Audit unavailable');await assert.rejects(readFile('denied.xlsx'),{code:'ENOENT'});
  }finally{process.chdir(original);await rm(folder,{recursive:true,force:true});}
});
