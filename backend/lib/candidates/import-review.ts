import {applyIngestionCorrections} from './ingestion-review';
import {cleanIngestionRows,layoutKey,rememberedLayout,suggestColumns,suggestRoles} from './ingestion-ai';
import { createHash } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { issueKinds } from '@/frontend/components/candidates/issue-kind';
import { previewImport } from './import';
import { FIXED_PREFIX, isFixedNote } from './normalize';
import { needsReview, parseSheet, type SheetRow } from './parse-sheet';
import { SHEET_FIELDS, type SheetField, type SheetMapping, type SheetSplits } from './sheet-fields';
import { CandidateActionError } from './records';

const fieldSchema=z.enum(Object.keys(SHEET_FIELDS) as [SheetField,...SheetField[]]);
const mappingSchema=z.record(z.string().max(250),fieldSchema.nullable());
const splitsSchema=z.record(z.string().max(250),z.object({separator:z.string().min(1).max(3),fields:z.tuple([fieldSchema.nullable(),fieldSchema.nullable()])}));
const rolesSchema=z.record(z.string().max(200),z.string().trim().min(1).max(200)).refine(r=>Object.keys(r).length<=500);
const roleForAllSchema=z.string().trim().max(200).nullable().transform(v=>v||null);

/** One role in the sheet: what the rows say, what it will be saved as, how many rows, and whether a position is open for it. */
export interface PreviewRole {value:string;title:string;rows:number;open:boolean}

async function openPositionTitles(client:SupabaseClient,orgId:string):Promise<string[]> {
  const {data,error}=await client.from('candidate_positions').select('title').eq('organization_id',orgId).eq('status','open').is('deleted_at',null).limit(300);
  return error?[]:[...new Set((data??[]).map(r=>String(r.title??'').trim()).filter(Boolean))];
}

/** Rename each row's role; "Set role for all rows" wins over the per-role choice. */
function applyRoles(rows:SheetRow[],roles:Record<string,string>,roleForAll:string|null) {
  for(const row of rows){
    if(!row.clean)continue;
    const from=row.clean.role;
    const to=roleForAll??(from?roles[from]:undefined);
    if(!to||to===from)continue;
    row.clean.role=to;
    row.issues.push(`${FIXED_PREFIX}Role ${from?`"${from}" `:''}saved as "${to}"`);
  }
}

/**
 * Owner 2026-12-15: the model's column matches are tried on the rows before HR sees them. A match that makes most of
 * the rows with a value in that column need review is dropped (the column stays a detail), so one wrong guess cannot
 * flag a whole sheet.
 */
function checkSuggestions(bytes:Uint8Array,fileName:string,headerRow:number,mapping:SheetMapping,splits:SheetSplits,trial:{mapping:SheetMapping;splits:SheetSplits;fromModel:string[]}) {
  const keep={mapping:{...trial.mapping},splits:{...trial.splits}};
  const dropped:string[]=[];
  if(!trial.fromModel.length)return {...keep,dropped};
  const base={mapping:{...mapping},splits:{...splits}};
  for(const [h,f] of Object.entries(trial.mapping))if(!trial.fromModel.includes(h)&&!Object.hasOwn(base.mapping,h))base.mapping[h]=f;
  for(const [h,sp] of Object.entries(trial.splits))if(!trial.fromModel.includes(h)&&!base.splits[h])base.splits[h]=sp;
  const before=new Set(parseSheet(bytes,fileName,base.mapping,headerRow,base.splits).rows.filter(r=>needsReview(r.issues)).map(r=>r.rowNumber));
  for(const header of trial.fromModel){
    const tryMapping=trial.splits[header]?base.mapping:{...base.mapping,[header]:trial.mapping[header]};
    const trySplits=trial.splits[header]?{...base.splits,[header]:trial.splits[header]}:base.splits;
    const rows=parseSheet(bytes,fileName,tryMapping,headerRow,trySplits).rows.filter(r=>r.raw[header]);
    const broken=rows.filter(r=>needsReview(r.issues)&&!before.has(r.rowNumber)).length;
    if(rows.length>=3&&broken/rows.length>0.5){delete keep.splits[header];keep.mapping[header]=null;dropped.push(header);}
  }
  return {...keep,dropped};
}

/**
 * Review stores only hashes and mapping; candidate cells remain in the HR browser until approval.
 * Owner 2026-12-15: the first preview of a sheet fills in what HR has not chosen: column matches (remembered, else the
 * model) and role names (open positions, else the model). The preview returns them as HR's choices, and approval sends
 * them back, so approval never asks the model and imports exactly what the preview showed.
 */
export async function reviewSheet(client:SupabaseClient,args:{orgId:string;userId:string;bytes:Uint8Array;fileName:string;mapping:unknown;headerRow:unknown;options:Record<string,unknown>;reviewId?:string|null;corrections?:unknown;roles?:unknown;roleForAll?:unknown;splits?:unknown}) {
  const mapping=mappingSchema.safeParse(args.mapping);
  const headerRow=z.coerce.number().int().min(0).max(100).safeParse(args.headerRow);
  const givenRoles=rolesSchema.safeParse(args.roles??{});
  const roleForAll=roleForAllSchema.safeParse(args.roleForAll??null);
  const givenSplits=splitsSchema.safeParse(args.splits??{});
  if (!givenSplits.success) throw new CandidateActionError(400,'Choose valid column splits.');
  if (!mapping.success || !headerRow.success) throw new CandidateActionError(400,'Choose valid column mappings and a header row from 1 to 100.');
  if (!givenRoles.success || !roleForAll.success) throw new CandidateActionError(400,'Choose valid role names (up to 200 characters).');
  const approving=!!args.reviewId;
  const fileHash=createHash('sha256').update(args.bytes).digest('hex');
  let effective=mapping.data;
  let splits=givenSplits.data as SheetSplits;
  let parsed=parseSheet(args.bytes,args.fileName,effective,headerRow.data,splits);
  const layout=layoutKey((parsed.columns??[]).map(c=>c.header));
  const memory=approving?null:await rememberedLayout(client,args.orgId,layout);
  const columnNotes:string[]=[];
  if(!approving){
    const suggested=await suggestColumns(client,args.orgId,parsed,effective,memory,layout,undefined,true,splits);
    const checked=checkSuggestions(args.bytes,args.fileName,headerRow.data,effective,splits,suggested);
    if(checked.dropped.length)columnNotes.push(`AI matches that did not fit the data were not used: ${checked.dropped.slice(0,5).join(', ')}. Those columns are kept as profile details; change them below if needed.`);
    if(Object.keys(checked.mapping).length||Object.keys(checked.splits).length){
      effective={...checked.mapping,...effective};splits={...checked.splits,...splits};
      parsed=parseSheet(args.bytes,args.fileName,effective,headerRow.data,splits);
    }
  }

  await cleanIngestionRows(client,args.orgId,parsed.rows,undefined,!approving);
  // Roles: HR's choice (sent back by the preview), else remembered for this layout, else open positions / the model.
  const counts=new Map<string,number>();
  for(const row of parsed.rows)if(row.clean?.role)counts.set(row.clean.role,(counts.get(row.clean.role)??0)+1);
  const values=[...counts.keys()];
  const openTitles=await openPositionTitles(client,args.orgId);
  const roles:Record<string,string>={};
  const unresolved:string[]=[];
  for(const value of values){
    const chosen=givenRoles.data[value]??memory?.roles[value];
    if(chosen)roles[value]=chosen;else unresolved.push(value);
  }
  if(unresolved.length){
    // Spellings that differ only in capitals or spacing are one role, written as most rows write it.
    const key=(v:string)=>v.toLowerCase().replace(/\s+/g,' ').trim();
    const common=new Map<string,string>();
    for(const value of unresolved){const k=key(value),best=common.get(k);if(!best||(counts.get(value)??0)>(counts.get(best)??0))common.set(k,value);}
    const distinct=[...new Set(common.values())];
    const named=await suggestRoles(client,args.orgId,distinct,(parsed.columns??[]).map(c=>c.header),openTitles,undefined,!approving);
    for(const value of unresolved){const base=common.get(key(value))!;roles[value]=named[base]??base;}
  }
  applyRoles(parsed.rows,roles,roleForAll.data);
  applyIngestionCorrections(parsed.rows,args.corrections);
  const sourceRows=new Map(parsed.rows.map(r=>[r.rowNumber,r.clean]));
  const plan=await previewImport(client,args.orgId,parsed);
  const options={...args.options,headerRow:headerRow.data,corrections:args.corrections??{},layout,roles,roleForAll:roleForAll.data,splits};
  if(args.reviewId) {
    if(!z.uuid().safeParse(args.reviewId).success) throw new CandidateActionError(400,'Invalid import review.');
    const {data,error}=await client.from('candidate_import_reviews').select('*').eq('organization_id',args.orgId).eq('created_by',args.userId).eq('id',args.reviewId).maybeSingle();
    if(error) throw new CandidateActionError(503,'Could not load the import review.');
    if(!data || data.status!=='pending' || new Date(data.expires_at).getTime()<=Date.now() || data.file_hash!==fileHash || data.file_name!==args.fileName || stable(data.mapping)!==stable(effective) || stable(data.options)!==stable(options) || data.plan_hash!==plan.planHash) throw new CandidateActionError(409,'The file, mapping, or candidate data changed. Refresh the preview before approving.');
    const claim=await client.from('candidate_import_reviews').update({status:'applying',approved_at:new Date().toISOString()}).eq('id',data.id).eq('organization_id',args.orgId).eq('status','pending').select('id').maybeSingle();
    if(claim.error || !claim.data) throw new CandidateActionError(409,'This review has already been approved. Refresh the preview.');
    return {parsed,planHash:plan.planHash,reviewId:data.id as string,preview:null};
  }
  const {data,error}=await client.from('candidate_import_reviews').insert({organization_id:args.orgId,created_by:args.userId,file_hash:fileHash,file_name:args.fileName,mapping:effective,options,plan_hash:plan.planHash}).select('id').single();
  if(error || !data) throw new CandidateActionError(503,'Could not save the import preview. Apply the candidate search migration and try again.');
  const titles=new Set(openTitles.map(t=>t.toLowerCase()));
  const finalCounts=new Map<string,number>();
  for(const row of parsed.rows)if(row.clean?.role)finalCounts.set(row.clean.role,(finalCounts.get(row.clean.role)??0)+1);
  const previewRoles:PreviewRole[]=values.map(value=>({value,title:roleForAll.data??roles[value],rows:counts.get(value)??0,open:titles.has((roleForAll.data??roles[value]).toLowerCase())}));
  const warnings=[...parsed.warnings,...columnNotes];
  const noPosition=[...finalCounts.keys()].filter(t=>!titles.has(t.toLowerCase()));
  if(noPosition.length) warnings.push(`No open position yet for: ${noPosition.slice(0,8).join(', ')}${noPosition.length>8?` and ${noPosition.length-8} more`:''}. These candidates are still saved with their role.`);
  const flagged=parsed.rows.filter(r=>r.issues.some(i=>!isFixedNote(i)));
  return {parsed,planHash:plan.planHash,reviewId:data.id as string,preview:{
    reviewId:data.id as string,columns:parsed.columns??[],headerRow:parsed.headerRow??1,mapping:effective,splits,remembered:!!memory,
    roles:previewRoles,roleMap:roles,roleForAll:roleForAll.data,report:plan.report,warnings,
    // Problems grouped by kind across every row, so HR acts on a kind at once instead of row by row.
    issueGroups:issueKinds(flagged.map(r=>({issues:r.issues.filter(i=>!isFixedNote(i))}))).slice(0,30).map(([kind,rows])=>({kind,rows})),
    rows:parsed.rows.slice(0,50).map(r=>({rowNumber:r.rowNumber,name:sourceRows.get(r.rowNumber)?.fullName??null,issues:r.issues,cleaned:sourceRows.get(r.rowNumber)??null})),
  }};
}

function stable(value:unknown):string {return JSON.stringify(value,(_key,v)=>v && typeof v==='object' && !Array.isArray(v)?Object.fromEntries(Object.entries(v).sort(([a],[b])=>a.localeCompare(b))):v);}
