import { createHash } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { previewImport } from './import';
import { parseSheet } from './parse-sheet';
import { SHEET_FIELDS, type SheetField } from './sheet-fields';
import { CandidateActionError } from './records';

const mappingSchema=z.record(z.string().max(250),z.enum(Object.keys(SHEET_FIELDS) as [SheetField,...SheetField[]]).nullable());

/** Review stores only hashes and mapping; candidate cells remain in the HR browser until approval. */
export async function reviewSheet(client:SupabaseClient,args:{orgId:string;userId:string;bytes:Uint8Array;fileName:string;mapping:unknown;headerRow:unknown;options:Record<string,unknown>;reviewId?:string|null}) {
  const mapping=mappingSchema.safeParse(args.mapping);
  const headerRow=z.coerce.number().int().min(0).max(100).safeParse(args.headerRow);
  if (!mapping.success || !headerRow.success) throw new CandidateActionError(400,'Choose valid column mappings and a header row from 1 to 100.');
  const chosen=Object.values(mapping.data).filter(Boolean);
  if(new Set(chosen).size!==chosen.length) throw new CandidateActionError(400,'Map each candidate field to only one column.');
  const fileHash=createHash('sha256').update(args.bytes).digest('hex');
  const parsed=parseSheet(args.bytes,args.fileName,mapping.data,headerRow.data);
  const plan=await previewImport(client,args.orgId,parsed);
  const options={...args.options,headerRow:headerRow.data};
  if(args.reviewId) {
    if(!z.uuid().safeParse(args.reviewId).success) throw new CandidateActionError(400,'Invalid import review.');
    const {data,error}=await client.from('candidate_import_reviews').select('*').eq('organization_id',args.orgId).eq('created_by',args.userId).eq('id',args.reviewId).maybeSingle();
    if(error) throw new CandidateActionError(503,'Could not load the import review.');
    if(!data || data.status!=='pending' || new Date(data.expires_at).getTime()<=Date.now() || data.file_hash!==fileHash || data.file_name!==args.fileName || stable(data.mapping)!==stable(mapping.data) || stable(data.options)!==stable(options) || data.plan_hash!==plan.planHash) throw new CandidateActionError(409,'The file, mapping, or candidate data changed. Refresh the preview before approving.');
    const claim=await client.from('candidate_import_reviews').update({status:'applying',approved_at:new Date().toISOString()}).eq('id',data.id).eq('organization_id',args.orgId).eq('status','pending').select('id').maybeSingle();
    if(claim.error || !claim.data) throw new CandidateActionError(409,'This review has already been approved. Refresh the preview.');
    return {parsed,planHash:plan.planHash,reviewId:data.id as string,preview:null};
  }
  const {data,error}=await client.from('candidate_import_reviews').insert({organization_id:args.orgId,created_by:args.userId,file_hash:fileHash,file_name:args.fileName,mapping:mapping.data,options,plan_hash:plan.planHash}).select('id').single();
  if(error || !data) throw new CandidateActionError(503,'Could not save the import preview. Apply the candidate search migration and try again.');
  return {parsed,planHash:plan.planHash,reviewId:data.id as string,preview:{reviewId:data.id as string,columns:parsed.columns??[],headerRow:parsed.headerRow??1,report:plan.report,warnings:parsed.warnings,rows:parsed.rows.slice(0,50).map(r=>({rowNumber:r.rowNumber,name:r.clean?.fullName??null,issues:r.issues}))}};
}

function stable(value:unknown):string {return JSON.stringify(value,(_key,v)=>v && typeof v==='object' && !Array.isArray(v)?Object.fromEntries(Object.entries(v).sort(([a],[b])=>a.localeCompare(b))):v);}
