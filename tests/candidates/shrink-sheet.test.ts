import assert from 'node:assert/strict';
import {it} from 'node:test';
import * as XLSX from 'xlsx';
import {parseSheet} from '../../backend/lib/candidates/parse-sheet';
import {shrinkWorkbook} from '../../frontend/components/candidates/shrink-sheet';

// Owner 2026-12-15: a big Excel file is shrunk in the browser; the server must read exactly the same rows from it.
it('shrinking a workbook keeps every tab, row, value and date', ()=>{
  const wb=XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb,XLSX.utils.aoa_to_sheet([['Report'],['Total',3]]),'Summary');
  const rows:unknown[][]=[['Candidate Name','Email','Phone','Role','Sourcing Date','Expected CTC']];
  for(let i=0;i<300;i++)rows.push([`Person ${i}`,`p${i}@example.test`,`98${String(10000000+i)}`,'Analyst',new Date(Date.UTC(2026,10,1+(i%28))),'5 LPA']);
  const ws=XLSX.utils.aoa_to_sheet(rows,{cellDates:true,dateNF:'dd-mmm-yyyy'});
  XLSX.utils.book_append_sheet(wb,ws,'All Candidates');
  const original=new Uint8Array(XLSX.write(wb,{type:'array',bookType:'xlsx'}));
  const small=shrinkWorkbook(original);
  assert.ok(small);
  const a=parseSheet(original,'big.xlsx'),b=parseSheet(small,'big.xlsx');
  assert.equal(b.worksheet,'All Candidates');assert.equal(b.rows.length,300);
  assert.deepEqual(b.rows.map(r=>[r.raw,r.clean,r.issues]),a.rows.map(r=>[r.raw,r.clean,r.issues]));
  assert.equal(b.rows[0].clean?.sourcingDate,'2026-11-01');
});

