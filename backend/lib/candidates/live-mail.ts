import type { SupabaseClient } from '@supabase/supabase-js';
import { captureMessage } from '@sentry/nextjs';
import { ZohoMailService, type ZohoMailMessage } from '@/backend/services/zohoMailService';
import { htmlToText } from '@/backend/lib/mail/text';
import { CandidateActionError } from './records';
import { connection, grant, type Connection } from './resume-mail';
import type { RecruitmentEmail } from './email';

export function mailSearch(q: string, from: string, to: string, folder: string, name?: string, subjectOnly=false, sender="", attachments=false) {
  if (q.length > 200 || /[\x00-\x1f]/.test(q)) throw new CandidateActionError(400,'Choose a shorter search.');
  if (sender.length>200 || /[\x00-\x1f]|::/.test(sender) || q.includes('::') || (from && to && from>to)) throw new CandidateActionError(400,'Check your search filters and date range.');
  const parts: string[] = [];
  const quote = (s:string) => '"' + s.replace(/["\\]/g,' ').trim() + '"';
  if (q) parts.push((subjectOnly ? 'subject:' : 'entire:') + quote(q));
  if (sender) parts.push('sender:'+quote(sender));
  if (attachments) parts.push('has:attachment');
  for (const [key,date] of [['fromDate',from],['toDate',to]]) {
    if (!date) continue;
    const d = new Date(date);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(+d) || d.toISOString().slice(0,10)!==date) throw new CandidateActionError(400,'Choose a valid date.');
    parts.push(key + ':' + d.toLocaleDateString('en-GB',{day:'2-digit',month:'short',year:'numeric',timeZone:'UTC'}).replaceAll(' ','-'));
  }
  if (folder==='archive') parts.push('in:archive');
  if (parts.length && folder==='starred') parts.push('has:flags');
  if (parts.length && ['spam','trash'].includes(folder)) parts.push('inclspamtrash:true');
  if (parts.length && name && !['archive','starred'].includes(folder) && (folder!=='inbox'||(!q&&!sender&&!attachments))) parts.push('in:'+quote(name));
  return parts.join('::');
}

export function mailSignal(subject:string, preview:string, sender:string) {
  if (/\b(otp|one.time password|verification code|newsletter|unsubscribed?|promotion|special offer)\b/i.test(subject)) return 'skip';
  const text = subject + ' ' + preview.slice(0,500);
  if (/\b(nvite|naukri|résumé|resume|cv|job application|applying for)\b/i.test(text)) return 'application';
  if (/^(no-?reply|notifications?)@/i.test(sender)) return 'skip';
  return /\b(interview|hiring|recruit\w*|vacanc\w*|candidate|applicant|job opening|position|offer letter|joining date|staffing|manpower|need (?:an? |\d+ )?(?:supervisors?|managers?|employees?|workers?))\b/i.test(text) ? 'review' : 'other';
}

function available(c:Connection) {
  if (!c.active || !c.refresh_token_enc) throw new CandidateActionError(409,'Resume or reconnect this mailbox to read Zoho Mail.');
}

export async function livePage(db:SupabaseClient,c:Connection,p:URLSearchParams) {
  available(c);
  const folder=p.get('live') || 'inbox', page=Number(p.get('page')||1), size=Number(p.get('pageSize')||50);
  if (!['inbox','sent','archive','spam','trash','starred'].includes(folder) || !Number.isInteger(page)||page<1||page>100000||![30,50,100].includes(size)) throw new CandidateActionError(400,'Choose a valid folder and page.');
  const g=grant(c,db), offset=(page-1)*size;
  const folders=await ZohoMailService.listFoldersWithGrant(g,c.address);
  const target=folders.find(f=>f.folderType.toLowerCase()===folder || f.folderName.toLowerCase()===folder);
  if (!target && !['archive','starred'].includes(folder)) throw new CandidateActionError(409,'Zoho did not return this folder. Check the mailbox connection.');
  const searchKey=mailSearch(p.get('q')?.trim()||'',p.get('from')||'',p.get('to')||'',folder,target?.folderName,p.get('subject')==='1',p.get('sender')?.trim(),p.get('attachments')==='1');
  const {items,fetched}=await ZohoMailService.listPage({grant:g},{address:c.address,folderId:searchKey?undefined:target?.folderId,
    searchKey,flagged:folder==='starred'&&!searchKey,includeSent:folder==='sent'||folder==='starred',live:true,start:offset+1,limit:size+1});
  const batch=items.slice(0,size).filter(m=>m.folderId && m.messageId);
  const saved=batch.length ? await db.from('recruitment_mail_inbox').select('id,message_id,candidate_id,sender,subject,work')
    .eq('organization_id',c.organization_id).eq('connection_id',c.id).in('message_id',batch.map(m=>m.messageId)) : {data:[],error:null};
  if (saved.error) throw saved.error;
  const byId=new Map(saved.data?.map(m=>[m.message_id,m]));
  const messages:RecruitmentEmail[]=[];
  for(const m of batch){
    const local=byId.get(m.messageId);
    if(local && !local.sender && !local.subject) continue;
    if(folder==='inbox' && !p.get('q') && !p.get('sender') && !p.get('attachments') && !p.get('from') && !p.get('to') && ['done','snoozed'].includes(local?.work?.state)) continue;
    const sent=folder==='sent'||folders.some(f=>f.folderId===m.folderId && (f.folderType.toLowerCase()==='sent'||/^sent( mail)?$/i.test(f.folderName)));
    messages.push({id:['zoho',c.id,m.folderId,m.messageId].join(':'), connection_id:c.id, candidate_id:local?.candidate_id??null,
      message_id:m.messageId,thread_id:m.threadId,folder_id:m.folderId,direction:sent?'outgoing':'incoming',status:sent?'sent':'received',
      sender:m.fromAddress,recipient:m.toAddress.join(', ')||c.address,subject:m.subject,body:htmlToText(m.summary,500),received_at:m.sentAt,
      reply_to_id:null,created_by:null,attempted_at:null,updated_at:m.sentAt,last_error:null,has_attachments:m.hasAttachment,
      unread:m.unread,flagged:m.flagged,work:local?.work??null});
  }
  return {messages,total:offset+Math.min(size,fetched),more:fetched>size};
}

// Never accept sender, direction or recipient information supplied by the browser.
export async function resolveMail(db:SupabaseClient,org:string,id:unknown) {
  if (typeof id!=='string'||!id.startsWith('zoho:')) return id;
  const parts=/^zoho:([a-f0-9-]{36}):(\d{1,30}):(\d{1,30})$/i.exec(id);
  if(!parts) throw new CandidateActionError(400,'Invalid mailbox reference.');
  const [,box,folder,remote]=parts;
  const c=await connection(db,org,box);
  available(c);
  const find=()=>db.from('recruitment_mail_messages').select('id,sender,subject,folder_id').eq('organization_id',org).eq('connection_id',box).eq('message_id',remote).maybeSingle();
  let saved=await find();
  if(saved.error) throw saved.error;
  if(!saved.data||saved.data.folder_id!==folder){
    const g=grant(c,db);
    const m:ZohoMailMessage=await ZohoMailService.messageDetails(g,c.address,folder,remote);
    const own=(await ZohoMailService.listFoldersWithGrant(g,c.address)).some(f=>f.folderId===folder && (f.folderType.toLowerCase()==='sent'||/^sent( mail)?$/i.test(f.folderName)));
    const {error}=await db.rpc('recruitment_ingest_mail',{p_org:org,p_connection:box,p_items:[{
      reference:true,message_id:remote,thread_id:m.threadId,folder_id:folder,direction:own?'outgoing':'incoming',
      sender:m.fromAddress,recipient:m.toAddress.join(', ')||c.address,to_list:m.toAddress,cc_list:m.ccAddress,subject:m.subject,received_at:m.sentAt
    }]});
    if(error) throw error;
    saved=await find();
    if(saved.error) throw saved.error;
  }
  if(!saved.data || (!saved.data.sender && !saved.data.subject)) throw new CandidateActionError(404,'Email unavailable.');
  return saved.data.id as string;
}

export function mailFailure(operation:string) {
  captureMessage('Recruitment mailbox request failed',{level:'warning',tags:{operation}});
}
