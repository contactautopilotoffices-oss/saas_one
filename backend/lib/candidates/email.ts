import { mailSignal, mailFailure } from './live-mail';
import { channelEnabled } from "./hrms-notifications";
import { emailLayout, textHtml } from './workflow-email';
import { loadRecruitmentConfig } from './requisitions';
import type { SupabaseClient } from '@supabase/supabase-js';
import { canContactCandidate } from './candidate-consent';
import { z } from 'zod';
import { ZohoMailService, ZohoMailSendError } from '@/backend/services/zohoMailService';
import { htmlToText, structuredEmailText } from '@/backend/lib/mail/text';
import type { EmailWork } from './email-work';
import type { Actor } from './actions';
import { CandidateActionError } from './records';
import { connection, grant, locked, MAIL_CONNECTIONS, mailId } from './resume-mail';
import { createRequisition, getRequisition, requisitionAccess } from './requisitions';

const TABLE = 'recruitment_mail_messages';
const COLUMNS = 'id, connection_id, candidate_id, message_id, thread_id, folder_id, direction, status, sender, recipient, subject, body, reply_to_id, created_by, received_at, attempted_at, last_error, updated_at';
type Mail = Pick<typeof ZohoMailService, 'listFolders' | 'listPage' | 'getMessageContentWithGrant' | 'sendMessageWithGrant'>;
export interface RecruitmentEmail {
  work?: EmailWork | null;
  has_attachments?: boolean;
  id: string; connection_id: string; candidate_id: string | null; message_id: string | null; thread_id: string | null; folder_id: string | null;
  direction: 'incoming' | 'outgoing'; status: 'received' | 'draft' | 'scheduled' | 'sending' | 'sent' | 'failed' | 'unknown';
  sender: string; recipient: string; subject: string; body: string; body_loaded?: boolean; html?: string; unread?: boolean; flagged?: boolean; warning?: string; reply_to_id: string | null;
  created_by: string | null; received_at: string; attempted_at: string | null; last_error: string | null; updated_at: string;
}
export function emailDb(error: { code?: string; message: string } | null) {
  if (!error) return;
  if (['42P01', '42703', 'PGRST204', 'PGRST205'].includes(error.code ?? '')) {
    throw new CandidateActionError(503, 'Recruitment Email needs the inbox database update: run 20261129000014_recruitment_inbox.sql after the earlier recruitment migrations.');
  }
  throw new CandidateActionError(500, 'Could not save or load the email. Refresh before retrying.');
}
export async function emailConnections(db: SupabaseClient, orgId: string, userId: string) {
  const cols = 'id, address, folder_id, folder_name, since_date, active, can_send, email_scan_start, email_auto_sync, email_last_synced_at, email_last_error, refresh_token_enc';
  // can_manage arrives with 20261217000001; until then every mailbox reads as not yet reconnected.
  let result = await db.from(MAIL_CONNECTIONS).select(`${cols}, can_manage`).eq('organization_id', orgId).order('created_at');
  if (result.error && ['42703', 'PGRST204'].includes(result.error.code ?? '')) result = await db.from(MAIL_CONNECTIONS).select(cols).eq('organization_id', orgId).order('created_at') as typeof result;
  emailDb(result.error);
  const [access, { outreach }] = await Promise.all([requisitionAccess(db, userId, orgId), loadRecruitmentConfig(db, orgId)]);
  return { template: outreach.templates.find(t => t.id === "email_mailbox_message"), company: outreach.companyName, connections: (result.data ?? []).map(({ refresh_token_enc, ...c }) => ({ ...c, connected: Boolean(refresh_token_enc) })), canRaise: access.canRaise, userId };
}
export async function row(db: SupabaseClient, orgId: string, id: unknown): Promise<RecruitmentEmail> {
  const result = await db.from(TABLE).select(COLUMNS).eq('organization_id', orgId).eq('id', mailId(id)).maybeSingle();
  emailDb(result.error);
  if (!result.data) throw new CandidateActionError(404, 'That email is no longer here.');
  return result.data as RecruitmentEmail;
}
export async function listEmails(db: SupabaseClient, orgId: string, connectionId: unknown, input: { page?: string | null; pageSize?: string | null; candidateId?: string | null; direction?: string | null; status?: string | null; folder?: string | null; q?: string | null; from?: string | null; to?: string | null; scope?: string | null; state?: string | null; userId?: string }) {
  await connection(db, orgId, connectionId);
  if(input.folder)throw new CandidateActionError(400,'Choose a folder in the live mailbox.');
  const page = Number(input.page || 1);
  if (!Number.isInteger(page) || page < 1 || page > 100_000) throw new CandidateActionError(400, 'Choose a valid page.');
  const size = Number(input.pageSize || 30);
  if (![30,50,100].includes(size)) throw new CandidateActionError(400,'Choose 30, 50 or 100 emails per page.');
  let query = db.from('recruitment_mail_inbox').select(`${COLUMNS},work`, {count:'exact'}).eq('organization_id', orgId).eq('connection_id', connectionId);
  if(input.q?.trim()) {
    const q=input.q.trim();if(q.length>200)throw new CandidateActionError(400,'Use a shorter search.');
    const pattern='"%'+q.replace(/[\\%_"]/g,'\\$&')+'%"';
    query=query.or(`sender.ilike.${pattern},recipient.ilike.${pattern},subject.ilike.${pattern},body.ilike.${pattern}`);
  }
  for(const [name,value] of [['from',input.from],['to',input.to]] as const) if(value) {
    if(!/^\d{4}-\d{2}-\d{2}$/.test(value)||!Number.isFinite(Date.parse(value)))throw new CandidateActionError(400,'Choose a valid date.');
    query=name==='from'?query.gte('received_at',`${value}T00:00:00+05:30`):query.lt('received_at',new Date(Date.parse(`${value}T00:00:00+05:30`)+86_400_000).toISOString());
  }
  if(input.scope==='mine')query=query.eq('owner_id',mailId(input.userId));
  else if(input.scope==='unassigned')query=query.is('owner_id',null);
  else if(input.scope&&input.scope!=='team')throw new CandidateActionError(400,'Choose an inbox.');
  if(input.state==='starred')query=query.eq('starred',true);
  else if(input.state==='unread')query=query.eq('unread',true);
  else if(input.state==='important')query=query.in('priority',['urgent','important']);
  else if(input.state==='active')query=query.in('work_state',['open','waiting']);
  else if(input.state) {
    if(!['open','waiting','done','snoozed'].includes(input.state))throw new CandidateActionError(400,'Choose an email status.');
    query=query.eq('work_state',input.state);
  }
  if (input.candidateId) query = query.eq('candidate_id', mailId(input.candidateId));
  if (input.direction) {
    if (!['incoming', 'outgoing'].includes(input.direction)) throw new CandidateActionError(400, 'Choose incoming or outgoing mail.');
    query = query.eq('direction', input.direction);
  }
  // Mailbox folders: Drafts are unsent outgoing emails; Sent is every outgoing email that was attempted.
  if (input.status === 'draft' || input.status === 'scheduled') query = query.eq('status', input.status);
  else if (input.status === 'sent') query = query.not('status', 'in', '(draft,scheduled)');
  else if (input.status && input.status!=='outbox') throw new CandidateActionError(400, 'Choose sent, scheduled or draft emails.');
  if (input.status==='outbox') query=query.in('status',['sending','failed','unknown']);
  const result = await query.order('received_at', { ascending: false }).order('id').range((page - 1) * size, page * size - 1);
  emailDb(result.error);
  return { messages: (result.data ?? []) as RecruitmentEmail[], total: result.count ?? 0 };
}
export async function syncEmails(db: SupabaseClient, orgId: string, id: unknown, mail: Mail = ZohoMailService) {
  return locked(db, orgId, id, async c => {
    try {
      if (!c.active || !c.folder_id || !c.since_date) throw new CandidateActionError(409, 'Choose a folder and starting date in mailbox settings.');
      const g = grant(c, db);
      const managed=Boolean((c as unknown as {can_manage?:boolean}).can_manage);
      const typed=managed?await ZohoMailService.listFoldersWithGrant(g,c.address):[];
      const folders = managed?typed:await mail.listFolders({ grant: g }, c.address);
      if (!folders.some(f => f.folderId === c.folder_id)) throw new CandidateActionError(409, 'The selected folder is no longer available. Choose it again.');
      // Retain candidate correspondence from Zoho Sent even when sent outside the app.
      const extra=(m:{toAddress:string[];ccAddress:string[];subject:string;summary:string;fromAddress:string})=>({
        body:'', to_list:m.toAddress, cc_list:m.ccAddress, signal:mailSignal(m.subject,htmlToText(m.summary,500),m.fromAddress)
      });
      let added=0, complete=false, next=1;
      // Scan the newest page and catch up after outages without repeating the full mailbox history.
      const cutoff=c.email_last_synced_at && !c.email_last_error ? Date.parse(c.email_last_synced_at)-300000 : 0;
      for(const offset of [...new Set([1,c.email_scan_start||1])]) {
        const page=await mail.listPage({grant:g},{address:c.address,folderId:c.folder_id,start:offset,limit:30});
        const items=page.items.filter(m=>m.folderId===c.folder_id&&new Date(m.sentAt)>=new Date(c.since_date!)&&z.string().email().safeParse(m.fromAddress).success&&!c.addresses.some(a=>a.toLowerCase()===m.fromAddress.toLowerCase()))
          .map(m=>({message_id:m.messageId,thread_id:m.threadId,folder_id:m.folderId,sender:m.fromAddress,recipient:c.address,subject:m.subject.slice(0,500),received_at:m.sentAt,...extra(m)}));
        const saved=await db.rpc('recruitment_ingest_mail',{p_org:orgId,p_connection:c.id,p_items:items});emailDb(saved.error);added+=Number(saved.data)||0;
        complete=page.fetched<30||page.items.some(m=>new Date(m.sentAt)<new Date(c.since_date!));
        if(offset===1 && (c.email_scan_start||1)===1 && cutoff && page.items.some(m=>Date.parse(m.sentAt)<=cutoff))complete=true;
        next=complete?1:offset+page.fetched;
      }
      const sentFolder=typed.find(f=>f.folderType.toLowerCase()==='sent');
      if(sentFolder) {
        const page=await mail.listPage({grant:g},{address:c.address,folderId:sentFolder.folderId,start:1,limit:30});
        const own=new Set([c.address,...c.addresses].map(a=>a.toLowerCase()));
        const items=page.items.filter(m=>new Date(m.sentAt)>=new Date(c.since_date!)&&own.has(m.fromAddress.toLowerCase())&&m.toAddress.length)
          .map(m=>({direction:'outgoing',message_id:m.messageId,thread_id:m.threadId,folder_id:m.folderId,sender:m.fromAddress,recipient:m.toAddress.join(', ').slice(0,5000),subject:m.subject.slice(0,500),received_at:m.sentAt,...extra(m),signal:'other'}));
        if(items.length){
          const out=await db.rpc('recruitment_ingest_mail',{p_org:orgId,p_connection:c.id,p_items:items});emailDb(out.error);
          // Mail sent from Zoho is often not recruitment: it shows in Sent but does not take a place in the AI queue.
          const rows=await db.from(TABLE).select('id').eq('organization_id',orgId).eq('connection_id',c.id).eq('direction','outgoing').in('message_id',items.map(i=>i.message_id));emailDb(rows.error);
          if(rows.data?.length){const skip=await db.from('recruitment_mail_tasks').update({ai_status:'done'}).eq('organization_id',orgId).eq('connection_id',c.id).eq('ai_status','pending').in('latest_message_id',rows.data.map(r=>r.id));emailDb(skip.error);}
        }
      }
      const saved=await db.from(MAIL_CONNECTIONS).update({email_scan_start:next,email_last_synced_at:new Date().toISOString(),email_last_error:null}).eq('organization_id',orgId).eq('id',c.id);emailDb(saved.error);
      return {added,complete};
    } catch(error) {
      await db.from(MAIL_CONNECTIONS).update({email_last_synced_at:new Date().toISOString(),email_last_error:error instanceof CandidateActionError?error.message:'Could not sync Zoho Mail. Check the connection and retry.'}).eq('organization_id',orgId).eq('id',c.id);
      throw error;
    }
  });
}
export async function readEmail(db: SupabaseClient, orgId: string, id: unknown, mail: Mail = ZohoMailService, interactive=false) {
  const m = await row(db, orgId, id);
  if (!m.sender && !m.subject) throw new CandidateActionError(404,'This email has been removed.');
  if (m.message_id && ['received','sent'].includes(m.status) && (interactive || !m.body)) {
    const c = await connection(db, orgId, m.connection_id);
    try {
      if (!c.active) throw new CandidateActionError(409, 'Resume this mailbox to read new content.');
      const g=grant(c,db);
      const missingFolder=!m.folder_id;
      if(!m.folder_id && m.direction==='outgoing') {
        const sent=(await mail.listFolders({grant:g},c.address)).find(f=>/^sent( mail)?$/i.test(f.folderName));
        if(sent) m.folder_id=sent.folderId;
      }
      const body = await mail.getMessageContentWithGrant(m.message_id, m.folder_id, g, c.address);
      if(missingFolder && m.direction==='outgoing' && m.folder_id) {
        const repaired=await db.from(TABLE).update({folder_id:m.folder_id}).eq('organization_id',orgId).eq('id',m.id).is('folder_id',null);
        if(repaired.error) mailFailure('sent-folder');
      }
      m.body = structuredEmailText(body.content);
      m.body_loaded = true;
      if(interactive && /<[a-z][^>]*>/i.test(body.content)) m.html=body.content;
    } catch(error) {
      if(!interactive || !m.body) throw error;
      mailFailure('content');
      m.warning='Zoho is unavailable. Showing the saved text, which may be incomplete.';
    }
  }
  const related = await db.from(TABLE).select(COLUMNS).eq('organization_id', orgId).eq('connection_id', m.connection_id)
    .eq('thread_id', m.thread_id || m.message_id || m.id).order('received_at').limit(100);
  emailDb(related.error);
  const req = await db.from('recruitment_requisitions').select('id').eq('organization_id', orgId).eq('source_mail_id', m.id).maybeSingle();
  emailDb(req.error);
  return { message: m, thread: (related.data ?? []) as RecruitmentEmail[], requisitionId: req.data?.id ?? null };
}
const Draft = z.object({ id: z.string().uuid(), connectionId: z.string().uuid(), candidateId: z.string().uuid().optional(), replyToId: z.string().uuid().optional(),
  // A new email to anyone (owner 2026-12-17): up to 20 addresses, kept as one comma-separated recipient line.
  to: z.array(z.string().trim().toLowerCase().email().max(254)).min(1).max(20).optional(),
  // Stage 2 (owner 2026-12-17): Cc / Bcc and the formatted body the composer wrote. Need 20261217000001.
  cc: z.array(z.string().trim().toLowerCase().email().max(254)).max(20).optional(),
  bcc: z.array(z.string().trim().toLowerCase().email().max(254)).max(20).optional(),
  html: z.string().max(100_000).optional(),
  subject: z.string().trim().min(1).max(250).regex(/^[^\r\n]+$/), body: z.string().trim().min(1).max(20_000) });
/**
 * The composer's formatted body, cut down to plain formatting. It only ever goes out in the sender's own email and
 * is never rendered inside the app (the app shows `body`), so this is defence in depth, not the only guard.
 */
export function cleanEmailHtml(html: string) {
  return html
    .replace(/<\s*(script|style|iframe|object|embed|form|input|button|textarea|select|meta|link|base|svg|math)\b[\s\S]*?(<\s*\/\s*\1\s*>|$)/gi, '')
    .replace(/<\s*(script|style|iframe|object|embed|form|input|button|textarea|select|meta|link|base|svg|math)\b[^>]*>/gi, '')
    .replace(/\s+on[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/\s+(style|srcset|formaction)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/(href|src)\s*=\s*("|')?\s*(javascript|vbscript|data):[^"'\s>]*\2?/gi, '$1="#"');
}
const stage2 = (error: { code?: string; message: string } | null) => {
  if (error && ['42703', 'PGRST204', '42P01', 'PGRST205'].includes(error.code ?? '')) {
    throw new CandidateActionError(503, 'Cc, Bcc, formatting, attachments and scheduling need the mailbox database update: run 20261217000001_recruitment_mailbox_stage2.sql.');
  }
  emailDb(error);
};
/** The addresses in a stored recipient line ("a@x.com, b@y.com"). */
export const recipientList = (line: string) => line.split(',').map(a => a.trim()).filter(Boolean);
async function candidateRecipient(db: SupabaseClient, orgId: string, candidateId: string) {
  const result = await db.from('candidates').select('id, email, blacklisted_at').eq('organization_id', orgId).eq('id', candidateId).maybeSingle();
  emailDb(result.error);
  if (!result.data || !z.string().email().safeParse(result.data.email).success) throw new CandidateActionError(400, 'This candidate needs a valid email address on their record.');
  if (result.data.blacklisted_at) throw new CandidateActionError(409, 'This candidate is blacklisted. No email will be sent.');
  if (!await canContactCandidate(db, orgId, candidateId)) throw new CandidateActionError(409, 'This candidate cannot be contacted.');
  return String(result.data.email).trim().toLowerCase();
}
export async function saveEmailDraft(db: SupabaseClient, orgId: string, userId: string, input: unknown) {
  // A candidate or reply draft takes its recipient from the server only: any client "to" is ignored, as before.
  const raw = input && typeof input === 'object' ? { ...(input as Record<string, unknown>) } : input;
  if (raw && typeof raw === 'object' && ((raw as Record<string, unknown>).candidateId || (raw as Record<string, unknown>).replyToId)) delete (raw as Record<string, unknown>).to;
  const parsed = Draft.safeParse(raw);
  if (!parsed.success || [parsed.data.candidateId, parsed.data.replyToId, parsed.data.to].filter(Boolean).length !== 1) throw new CandidateActionError(400, 'Add who the email is to, and enter a subject and message.');
  const d = parsed.data;
  return locked(db, orgId, d.connectionId, async c => {
    if (!c.active || !c.can_send) throw new CandidateActionError(409, 'Connect this mailbox for sending and resume it first.');
    grant(c, db);
    let recipient: string; let candidateId = d.candidateId ?? null; let threadId: string | null = null;
    if (d.replyToId) {
      const incoming = await row(db, orgId, d.replyToId);
      if (incoming.connection_id !== c.id || incoming.direction !== 'incoming') throw new CandidateActionError(400, 'Choose an incoming email from this mailbox.');
      recipient = incoming.sender; candidateId = incoming.candidate_id;
      threadId = incoming.thread_id || incoming.message_id;
      if (candidateId) await candidateRecipient(db, orgId, candidateId);
    } else if (d.to) {
      recipient = [...new Set(d.to)].join(', ');
      // One recipient who is a known candidate: the email joins their history, as an email started from Candidates does.
      if (recipientList(recipient).length === 1) {
        const matches = await db.rpc('candidate_identity_matches', { p_org: orgId, p_profile: { email: recipient } });
        emailDb(matches.error);
        if ((matches.data ?? []).length === 1) candidateId = String(matches.data[0]);
      }
    }
    else recipient = await candidateRecipient(db, orgId, d.candidateId!);
    if (!recipientList(recipient).every(a => z.string().email().safeParse(a).success)) throw new CandidateActionError(400, 'The recipient address is not valid.');
    const existing = await db.from(TABLE).select(COLUMNS).eq('organization_id', orgId).eq('id', d.id).maybeSingle();
    emailDb(existing.error);
    if (existing.data && (existing.data.status !== 'draft' || existing.data.created_by !== userId || existing.data.connection_id !== c.id)) throw new CandidateActionError(409, 'This draft cannot be edited. Refresh the email list.');
    const values = { candidate_id: candidateId, sender: c.address, recipient, subject: d.subject, body: d.body,
      reply_to_id: d.replyToId ?? null, thread_id: threadId, updated_at: new Date().toISOString() };
    const saved = existing.data
      ? await db.from(TABLE).update(values).eq('organization_id', orgId).eq('id', d.id).eq('status', 'draft').select(COLUMNS).single()
      : await db.from(TABLE).insert({ ...values, id: d.id, organization_id: orgId, connection_id: c.id, direction: 'outgoing', status: 'draft', created_by: userId }).select(COLUMNS).single();
    emailDb(saved.error);
    if (d.cc?.length || d.bcc?.length || d.html !== undefined) {
      // Same updated_at as the save above, so the draft the sender sees is still the one they send.
      const extra = await db.from(TABLE).update({ cc_list: [...new Set(d.cc ?? [])], bcc_list: [...new Set(d.bcc ?? [])], body_html: d.html ? cleanEmailHtml(d.html) : null, updated_at: values.updated_at })
        .eq('organization_id', orgId).eq('id', d.id).eq('status', 'draft').select('id').single();
      // Formatting alone is optional: before the stage 2 update the plain text is sent. Cc and Bcc are not optional.
      if (!(extra.error && !d.cc?.length && !d.bcc?.length && ['42703', 'PGRST204'].includes(extra.error.code ?? ''))) stage2(extra.error);
    }
    return { message: saved.data as RecruitmentEmail };
  });
}
/** Cc, Bcc and formatted body of a draft. Empty before the stage 2 database update. */
async function draftExtras(db: SupabaseClient, orgId: string, id: string) {
  const r = await db.from(TABLE).select('cc_list,bcc_list,body_html').eq('organization_id', orgId).eq('id', id).maybeSingle();
  if (r.error && ['42703', 'PGRST204'].includes(r.error.code ?? '')) return { cc: [] as string[], bcc: [] as string[], html: null as string | null };
  emailDb(r.error);
  return { cc: (r.data?.cc_list ?? []) as string[], bcc: (r.data?.bcc_list ?? []) as string[], html: (r.data?.body_html ?? null) as string | null };
}
/** A draft's Cc, Bcc and formatting, for reopening it. Only the person who wrote it gets them. */
export async function draftDetails(db: SupabaseClient, orgId: string, userId: string, id: unknown) {
  const m = await row(db, orgId, id);
  if (m.created_by !== userId || m.direction !== 'outgoing' || m.status !== 'draft') throw new CandidateActionError(403, 'Only the person who wrote this draft can open it.');
  return draftExtras(db, orgId, m.id);
}
const MAIL_FILES = 'recruitment_mail_files', MAIL_BUCKET = 'recruitment-mail', MAX_SEND_BYTES = 25 * 1024 * 1024;
async function draftFiles(db: SupabaseClient, orgId: string, draftId: string) {
  const r = await db.from(MAIL_FILES).select('file_name,file_size,content_type,storage_path').eq('organization_id', orgId).eq('draft_id', draftId).order('created_at');
  if (r.error && ['42P01', 'PGRST205'].includes(r.error.code ?? '')) return [];
  emailDb(r.error);
  const rows = r.data ?? [];
  if (rows.reduce((t, f) => t + Number(f.file_size), 0) > MAX_SEND_BYTES) throw new CandidateActionError(413, 'Attachments add up to more than 25 MB. Remove some before sending.');
  const files: { filename: string; content: Buffer; contentType?: string }[] = [];
  for (const f of rows) {
    const got = await db.storage.from(MAIL_BUCKET).download(String(f.storage_path));
    if (got.error || !got.data) throw new CandidateActionError(409, `${f.file_name} could not be read. Remove it and attach it again.`);
    files.push({ filename: String(f.file_name), content: Buffer.from(await got.data.arrayBuffer()), contentType: String(f.content_type) });
  }
  return files;
}
/** Removes a draft's files from storage and the table: on discard, and once the email has been sent. */
export async function purgeDraftFiles(db: SupabaseClient, orgId: string, draftId: string) {
  const r = await db.from(MAIL_FILES).delete().eq('organization_id', orgId).eq('draft_id', draftId).select('storage_path');
  if (r.error) return;
  if (r.data?.length) await db.storage.from(MAIL_BUCKET).remove(r.data.map(f => String(f.storage_path)));
}
export async function sendEmail(db: SupabaseClient, orgId: string, userId: string, id: unknown, reviewedAt: unknown, mail: Mail = ZohoMailService, action?: {url: string; label: string}) {
  const initial = await row(db, orgId, id);
  return locked(db, orgId, initial.connection_id, async c => {
    const m = await row(db, orgId, id);
    if (m.created_by !== userId || m.direction !== 'outgoing') throw new CandidateActionError(403, 'Only the person who wrote this draft can send it.');
    if (m.status === 'sent') return { message: m };
    if (m.status !== 'draft') throw new CandidateActionError(409, 'This email was already attempted. Check its status before retrying.');
    if (typeof reviewedAt !== 'string' || !Number.isFinite(Date.parse(reviewedAt)) || Date.parse(reviewedAt) !== new Date(m.updated_at).getTime()) throw new CandidateActionError(409, 'This draft changed after your preview. Open it and review it again.');
    if (!c.active || !c.can_send || !c.refresh_token_enc) throw new CandidateActionError(409, 'Connect this mailbox for sending and resume it first.');
    if (m.candidate_id) {
      const currentEmail = await candidateRecipient(db, orgId, m.candidate_id);
      if (!m.reply_to_id && currentEmail !== m.recipient) throw new CandidateActionError(409, 'The candidate email address changed. Create a fresh draft and review the recipient.');
    }
    const extras = await draftExtras(db, orgId, m.id);
    for (const address of [...new Set([...recipientList(m.recipient), ...extras.cc, ...extras.bcc])]) {
      const blocked = await db.from('candidates').select('id').eq('organization_id', orgId).ilike('email', address.replace(/[\\%_]/g, '\\$&')).not('blacklisted_at', 'is', null).limit(1);
      emailDb(blocked.error);
      if (blocked.data?.length) throw new CandidateActionError(409, `${address} belongs to a blacklisted candidate. No email will be sent.`);
      const matches = await db.rpc('candidate_identity_matches',{p_org:orgId,p_profile:{email:address}});
      emailDb(matches.error);
      for (const personId of matches.data ?? []) {
        if (!await canContactCandidate(db, orgId, personId)) throw new CandidateActionError(409, `${address} belongs to a candidate who cannot be contacted.`);
      }
    }
    const reply = m.reply_to_id ? await row(db, orgId, m.reply_to_id) : null;
    if (reply && (reply.connection_id !== c.id || reply.direction !== 'incoming' || reply.sender !== m.recipient)) throw new CandidateActionError(409, 'The reply destination changed. Create a fresh draft.');
    const { outreach } = await loadRecruitmentConfig(db, orgId);
    if (!action && !channelEnabled(outreach,'mailbox_message','email')) throw new CandidateActionError(409,'Mailbox emails are disabled in HR Configs.');
    const template = outreach.templates.find(t => t.id === 'email_mailbox_message');
    // Written in the mailbox composer: goes out as an ordinary email, as written. Otherwise the recruitment layout as before.
    const html = extras.html && !action ? cleanEmailHtml(extras.html)
      : emailLayout(outreach.companyName, m.subject, textHtml(m.body), [action ?? { url: `mailto:${c.address}`, label: template?.buttonLabel || 'Reply to recruitment' }]);
    const files = await draftFiles(db, orgId, m.id);
    const g = grant(c, db);
    const now = new Date().toISOString();
    const claimed = await db.from(TABLE).update({ status: 'sending', attempted_at: now, updated_at: now, last_error: null })
      .eq('organization_id', orgId).eq('id', m.id).eq('status', 'draft').select('id');
    emailDb(claimed.error);
    if (!claimed.data?.length) throw new CandidateActionError(409, 'This email is already being sent.');
    let sent: { messageId: string | null; threadId: string | null };
    try {
      sent = await mail.sendMessageWithGrant(g, { from: c.address, to: m.recipient, subject: m.subject, body: html, html: true,
        ...(extras.cc.length ? { cc: extras.cc.join(',') } : {}), ...(extras.bcc.length ? { bcc: extras.bcc.join(',') } : {}),
        ...(files.length ? { attachments: files } : {}), ...(reply ? { replyMessageId: reply.message_id! } : {}) });
    } catch (error) {
      const rejected = error instanceof ZohoMailSendError && error.rejected;
      const result = await db.from(TABLE).update({ status: rejected ? 'failed' : 'unknown', last_error: rejected ? 'Zoho refused the email. Check the address and sending permissions.' : 'Sending was not confirmed. Check Sent in Zoho before retrying.', updated_at: new Date().toISOString() }).eq('organization_id', orgId).eq('id', m.id).select(COLUMNS).single();
      emailDb(result.error); return { message: result.data as RecruitmentEmail };
    }
    const saved = await db.from(TABLE).update({ status: 'sent', ...(sent.messageId ? {body:'',body_html:null}:{}), message_id: sent.messageId, thread_id: sent.threadId || m.thread_id || sent.messageId,
      last_error: null, received_at: now, updated_at: new Date().toISOString() }).eq('organization_id', orgId).eq('id', m.id).select(COLUMNS).single();
    // A storage failure leaves "sending"; a repeated Send must never repeat the external POST.
    emailDb(saved.error);
    if (files.length) await purgeDraftFiles(db, orgId, m.id);
    return { message: saved.data as RecruitmentEmail };
  });
}
/** Schedule send (stage 2): the draft waits as "scheduled"; the recruitment email job sends it when due. */
export async function scheduleEmail(db: SupabaseClient, orgId: string, userId: string, id: unknown, sendAt: unknown) {
  const at = typeof sendAt === 'string' ? Date.parse(sendAt) : NaN;
  if (!Number.isFinite(at) || at < Date.now() + 60_000 || at > Date.now() + 60 * 86_400_000) throw new CandidateActionError(400, 'Choose a time at least a minute from now and within 60 days.');
  const m = await row(db, orgId, id);
  if (m.created_by !== userId || m.direction !== 'outgoing' || m.status !== 'draft') throw new CandidateActionError(409, 'Only your own unsent draft can be scheduled.');
  const c = await connection(db, orgId, m.connection_id);
  if (!c.active || !c.can_send) throw new CandidateActionError(409, 'Connect this mailbox for sending and resume it first.');
  const r = await db.from(TABLE).update({ status: 'scheduled', send_at: new Date(at).toISOString(), last_error: null, updated_at: new Date().toISOString() })
    .eq('organization_id', orgId).eq('id', m.id).eq('status', 'draft').select(COLUMNS).single();
  stage2(r.error);
  return { message: r.data as RecruitmentEmail };
}
export async function unscheduleEmail(db: SupabaseClient, orgId: string, userId: string, id: unknown) {
  const m = await row(db, orgId, id);
  if (m.created_by !== userId || m.status !== 'scheduled') throw new CandidateActionError(409, 'This email is not waiting to be sent.');
  const r = await db.from(TABLE).update({ status: 'draft', send_at: null, updated_at: new Date().toISOString() })
    .eq('organization_id', orgId).eq('id', m.id).eq('status', 'scheduled').select(COLUMNS).single();
  stage2(r.error);
  return { message: r.data as RecruitmentEmail };
}
/** Sends scheduled emails that are due, as the person who scheduled them, with every send check run again. */
export async function sendScheduledEmails(db: SupabaseClient, mail: Mail = ZohoMailService) {
  const due = await db.from(TABLE).select('id,organization_id,created_by').eq('status', 'scheduled').lte('send_at', new Date().toISOString()).order('send_at').limit(20);
  if (due.error) return { sent: 0, failed: 0 };
  let sent = 0, failed = 0;
  for (const d of due.data ?? []) {
    const ready = await db.from(TABLE).update({ status: 'draft', updated_at: new Date().toISOString() }).eq('organization_id', d.organization_id).eq('id', d.id).eq('status', 'scheduled').select('updated_at').maybeSingle();
    if (ready.error || !ready.data) continue;
    try {
      const r = await sendEmail(db, d.organization_id, d.created_by, d.id, new Date(ready.data.updated_at).toISOString(), mail);
      if (r.message.status === 'sent') sent++; else failed++;
    } catch (e) {
      if (e instanceof CandidateActionError && e.status === 409 && /busy/.test(e.message)) {
        // The mailbox was syncing or sending: keep it scheduled and try again on the next run.
        await db.from(TABLE).update({ status: 'scheduled', send_at: new Date(Date.now() + 4 * 60_000).toISOString() }).eq('organization_id', d.organization_id).eq('id', d.id).eq('status', 'draft');
        continue;
      }
      failed++;
      await db.from(TABLE).update({ status: 'failed', last_error: e instanceof CandidateActionError ? e.message : 'The scheduled send did not go out. Open the email and send it again.', updated_at: new Date().toISOString() })
        .eq('organization_id', d.organization_id).eq('id', d.id).eq('status', 'draft');
    }
  }
  return { sent, failed };
}
export async function resolveEmailSend(db: SupabaseClient, orgId: string, userId: string, id: unknown, resolution: unknown) {
  const m = await row(db, orgId, id);
  return locked(db, orgId, m.connection_id, async () => {
    const current = await row(db, orgId, id);
    if (current.created_by !== userId || current.direction !== 'outgoing') throw new CandidateActionError(403, 'Only the sender can resolve this email.');
    if (!['failed', 'unknown', 'sending'].includes(current.status) || (current.status === 'sending' && Date.now() - new Date(current.attempted_at!).getTime() < 5 * 60_000)) {
      throw new CandidateActionError(409, 'Wait for the send to finish, then refresh.');
    }
    if (!['sent', 'not_sent'].includes(String(resolution))) throw new CandidateActionError(400, 'Confirm whether this email is in Zoho Sent.');
    const result = await db.from(TABLE).update({ status: resolution === 'sent' ? 'sent' : 'draft', last_error: resolution === 'sent' ? 'Sender confirmed this email is in Zoho Sent.' : 'Sender confirmed this email was not sent; ready for review.', updated_at: new Date().toISOString() })
      .eq('organization_id', orgId).eq('id', current.id).select(COLUMNS).single();
    emailDb(result.error); return { message: result.data as RecruitmentEmail };
  });
}
export async function emailToRequisition(db: SupabaseClient, orgId: string, by: Actor, id: unknown, input: unknown) {
  const access = await requisitionAccess(db, by.id, orgId);
  if (!access.canRaise) throw new CandidateActionError(403, 'You do not have permission to raise hiring requests. The Tech team configures this access.');
  const m = await row(db, orgId, id);
  if (m.direction !== 'incoming') throw new CandidateActionError(400, 'Choose an incoming hiring request.');
  const existing = async () => {
    const result = await db.from('recruitment_requisitions').select('id').eq('organization_id', orgId).eq('source_mail_id', m.id).maybeSingle();
    emailDb(result.error); return result.data?.id as string | undefined;
  };
  const found = await existing();
  if (found) return getRequisition(db, orgId, found);
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new CandidateActionError(400, 'Review the hiring request details first.');
  try {
    const requisition = await createRequisition(db, orgId, by, { ...input, submit: false }, { sourceMailId: m.id });
    return { requisition };
  } catch (error) {
    const raced = await existing();
    if (raced) return getRequisition(db, orgId, raced);
    throw error;
  }
}
