import type {SupabaseClient} from '@supabase/supabase-js';
import {createHash} from 'node:crypto';
import {CandidateActionError} from './records';
import {providerGrant,type ProviderName} from './provider-connections';
import {staffOfferPdf} from './hiring';
const LINKS='recruitment_provider_links';
export const basicDate=(iso:string)=>new Date(iso).toISOString().replace(/[-:]/g,'').replace(/\.\d{3}Z$/,'Z');
export function calendarPayload(p:ProviderName,i:{id:string;round:string|null;at:string;venue:string|null},title:string){
 const start=new Date(i.at).toISOString(),end=new Date(+new Date(start)+3600000).toISOString();
 return p==='google_calendar'?{visibility:'private',summary:`${i.round||'Interview'} — ${title}`,start:{dateTime:start},end:{dateTime:end},location:i.venue||'',id:i.id.replaceAll('-','')}:{title:`${i.round||'Interview'} — ${title}`,dateandtime:{start:basicDate(start),end:basicDate(end),timezone:'Asia/Kolkata'},location:i.venue||'',isprivate:true};
}
async function link(db:SupabaseClient,orgId:string,p:ProviderName,id:string){const r=await db.from(LINKS).select('*').eq('organization_id',orgId).eq('provider',p).eq('entity_id',id).maybeSingle();if(r.error)throw r.error;return r.data;}
async function claim(db:SupabaseClient,orgId:string,p:ProviderName,id:string){
 // shortcut: uncertain writes require manual provider reconciliation; add recovery before automatic retries.
 const old=await link(db,orgId,p,id);if(old?.status==='processing'||old?.status==='unknown')throw new CandidateActionError(409,'A previous provider request is unconfirmed. Check the provider before retrying; contact Tech to reconcile it.');
 const r=old?await db.from(LINKS).update({status:'processing',updated_at:new Date().toISOString()}).eq('organization_id',orgId).eq('provider',p).eq('entity_id',id).eq('status',old.status).select('entity_id'):await db.from(LINKS).insert({organization_id:orgId,provider:p,entity_id:id}).select('entity_id');if(r.error||!r.data?.length)throw new CandidateActionError(409,'Provider request already in progress.');return old;
}
async function save(db:SupabaseClient,orgId:string,p:ProviderName,id:string,values:Record<string,unknown>){const r=await db.from(LINKS).update({...values,updated_at:new Date().toISOString()}).eq('organization_id',orgId).eq('provider',p).eq('entity_id',id);if(r.error)throw r.error;}
export async function syncCalendar(db:SupabaseClient,orgId:string,p:ProviderName,id:string){
 if(p==='zoho_sign'||p==='google_drive')throw new CandidateActionError(400,'Choose a calendar provider.');
 const r=await db.from('recruitment_interviews').select('id,round,at,venue,status,position_id,candidate_id').eq('organization_id',orgId).eq('id',id).single();if(r.error||!r.data)throw new CandidateActionError(404,'Interview not found.');
 const person=await db.from('candidates').select('id').eq('organization_id',orgId).eq('id',r.data.candidate_id).is('removed_at',null).maybeSingle();if(person.error||!person.data)throw new CandidateActionError(404,'Candidate is no longer available.');
 const i=r.data,g=await providerGrant(db,orgId,p);if(!g.calendarId)throw new CandidateActionError(409,'Choose a calendar under Email → Integrations.');
 const previous=await link(db,orgId,p,id);if(previous?.remote_id&&previous.remote_calendar_id!==g.calendarId)throw new CandidateActionError(409,'This interview belongs to another calendar. Restore that calendar selection before syncing.');if(i.status==='cancelled'&&previous?.status==='cancelled')return{status:'cancelled'};if(i.status==='cancelled'&&!previous?.remote_id)return{status:'Not on calendar'};
 const old=await claim(db,orgId,p,id),path=`/calendars/${encodeURIComponent(g.calendarId)}/events`;
 try{
 const pos=await db.from('candidate_positions').select('title').eq('organization_id',orgId).eq('id',i.position_id).single();if(pos.error)throw pos.error;
 const payload=calendarPayload(p,i,pos.data?.title||'Recruitment'),remote=old?.remote_id;
 if(i.status==='cancelled'){
  await g.request(path+'/'+encodeURIComponent(remote)+(p==='google_calendar'?'?sendUpdates=all':''),{method:'DELETE',headers:p==='zoho_calendar'?{etag:old.etag}:undefined});
  await save(db,orgId,p,id,{status:'cancelled'});return{status:'cancelled'};
 }
 const body=p==='google_calendar'?JSON.stringify({...payload,...(remote?{id:undefined}:{})}):new URLSearchParams({eventdata:JSON.stringify({...payload,...(remote?{uid:remote,etag:old.etag}:{})})});
 const response=await g.request(path+(remote?'/'+encodeURIComponent(remote):''),{method:remote?'PUT':'POST',headers:{'Content-Type':p==='google_calendar'?'application/json':'application/x-www-form-urlencoded'},body});
 const event=p==='google_calendar'?response:response.events?.[0];const remoteId=p==='google_calendar'?event?.id:event?.uid;if(!remoteId)throw new Error('Calendar did not confirm event identity.');
 await save(db,orgId,p,id,{remote_id:remoteId,remote_calendar_id:g.calendarId,etag:event.etag?String(event.etag):null,status:'synced'});return{status:'synced'};
 }catch(error){await save(db,orgId,p,id,{status:'unknown'});throw error;}
}
export async function prepareSignature(db:SupabaseClient,orgId:string,id:string){
 const r=await db.from('recruitment_offers').select('status,candidate_id,proposed_ctc').eq('organization_id',orgId).eq('id',id).single();if(r.error||!r.data)throw new CandidateActionError(404,'Offer not found.');
 if(!['approved','released','accepted'].includes(r.data.status))throw new CandidateActionError(409,'Complete offer approval before preparing a signature.');
 const old=await link(db,orgId,'zoho_sign',id);if(old?.remote_id)return signatureStatus(db,orgId,id);
 const candidate=await db.from('candidates').select('full_name,email').eq('organization_id',orgId).eq('id',r.data.candidate_id).is('removed_at',null).single();if(candidate.error||!candidate.data?.email)throw new CandidateActionError(409,'Candidate needs a valid email.');
 const pdf=await staffOfferPdf(db,orgId,id);if(!pdf)throw new CandidateActionError(409,'Upload the approved offer PDF first.');
 const g=await providerGrant(db,orgId,'zoho_sign');await claim(db,orgId,'zoho_sign',id);
 try{
 const form=new FormData();form.set('file',new Blob([new Uint8Array(pdf.content)],{type:'application/pdf'}),'offer.pdf');form.set('data',JSON.stringify({requests:{request_name:`Offer ${id}`,is_sequential:true,actions:[{action_type:'SIGN',recipient_name:candidate.data.full_name||'Candidate',recipient_email:candidate.data.email,signing_order:0,verify_recipient:true,verification_type:'EMAIL'}]}}));
 const response=await g.request('/requests',{method:'POST',body:form});const remote=response.requests?.request_id;if(!remote)throw new Error('Zoho Sign did not confirm the document.');
 await save(db,orgId,'zoho_sign',id,{remote_id:String(remote),document_hash:createHash('sha256').update(pdf.content).digest('hex'),status:'draft'});return{status:'draft',url:`${new URL(g.base).origin}/zs#/request/new/${encodeURIComponent(remote)}`};
 }catch(error){await save(db,orgId,'zoho_sign',id,{status:'unknown'});throw error;}
}
export async function signatureStatus(db:SupabaseClient,orgId:string,id:string){const old=await link(db,orgId,'zoho_sign',id);if(!old?.remote_id)throw new CandidateActionError(404,'Prepare the offer in Zoho Sign first.');const pdf=await staffOfferPdf(db,orgId,id);if(!pdf||createHash('sha256').update(pdf.content).digest('hex')!==old.document_hash)throw new CandidateActionError(409,'Offer PDF changed after preparing the signature. Reconcile the old request in Zoho Sign before creating a replacement.');const g=await providerGrant(db,orgId,'zoho_sign'),r=await g.request('/requests/'+encodeURIComponent(old.remote_id));const status=r.requests?.request_status;if(typeof status!=='string')throw new CandidateActionError(502,'Signature status unavailable.');await save(db,orgId,'zoho_sign',id,{status});return{status,url:`${new URL(g.base).origin}/zs#/request/${status==='draft'?'new':'details'}/${encodeURIComponent(old.remote_id)}`};}
export async function signedPdf(db:SupabaseClient,orgId:string,id:string){const {status}=await signatureStatus(db,orgId,id);if(status!=='completed')throw new CandidateActionError(409,'Signing is not completed.');const old=await link(db,orgId,'zoho_sign',id),g=await providerGrant(db,orgId,'zoho_sign');const r=await fetch(g.base+'/requests/'+encodeURIComponent(old!.remote_id)+'/pdf',{headers:g.headers,redirect:'error',signal:AbortSignal.timeout(25000)});if(!r.ok||!r.headers.get('content-type')?.includes('pdf'))throw new CandidateActionError(502,'Signed PDF unavailable.');return new Uint8Array(await r.arrayBuffer());}
