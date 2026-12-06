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
const COLUMNS = 'id, connection_id, candidate_id, message_id, thread_id, folder_id, direction, status, sender, recipient, subject, body, body_loaded, reply_to_id, created_by, received_at, attempted_at, last_error, updated_at';
type Mail = Pick<typeof ZohoMailService, 'listFolders' | 'listPage' | 'getMessageContentWithGrant' | 'sendMessageWithGrant'>;
export interface RecruitmentEmail {
  work?: EmailWork | null;
  id: string; connection_id: string; candidate_id: string | null; message_id: string | null; thread_id: string | null; folder_id: string | null;
  direction: 'incoming' | 'outgoing'; status: 'received' | 'draft' | 'sending' | 'sent' | 'failed' | 'unknown';
  sender: string; recipient: string; subject: string; body: string; body_loaded: boolean; reply_to_id: string | null;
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
  const result = await db.from(MAIL_CONNECTIONS).select('id, address, folder_id, folder_name, since_date, active, can_send, email_scan_start, email_auto_sync, email_last_synced_at, email_last_error, refresh_token_enc').eq('organization_id', orgId).order('created_at');
  emailDb(result.error);
  const [access, { outreach }] = await Promise.all([requisitionAccess(db, userId, orgId), loadRecruitmentConfig(db, orgId)]);
  return { template: outreach.templates.find(t => t.id === "email_mailbox_message"), company: outreach.companyName, connections: (result.data ?? []).map(({ refresh_token_enc, ...c }) => ({ ...c, connected: Boolean(refresh_token_enc) })), canRaise: access.canRaise, userId };
}
async function row(db: SupabaseClient, orgId: string, id: unknown): Promise<RecruitmentEmail> {
  const result = await db.from(TABLE).select(COLUMNS).eq('organization_id', orgId).eq('id', mailId(id)).maybeSingle();
  emailDb(result.error);
  if (!result.data) throw new CandidateActionError(404, 'That email is no longer here.');
  return result.data as RecruitmentEmail;
}
export async function listEmails(db: SupabaseClient, orgId: string, connectionId: unknown, input: { page?: string | null; pageSize?: string | null; candidateId?: string | null; direction?: string | null; q?: string | null; from?: string | null; to?: string | null; scope?: string | null; state?: string | null; userId?: string }) {
  await connection(db, orgId, connectionId);
  const page = Number(input.page || 1);
  if (!Number.isInteger(page) || page < 1 || page > 100_000) throw new CandidateActionError(400, 'Choose a valid page.');
  const size = Number(input.pageSize || 30);
  if (![30,50,100].includes(size)) throw new CandidateActionError(400,'Choose 30, 50 or 100 emails per page.');
  let query = db.from('recruitment_mail_inbox').select(`${COLUMNS},work`, { count: 'exact' }).eq('organization_id', orgId).eq('connection_id', connectionId);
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
  else if(input.state) {
    if(!['open','waiting','done','snoozed'].includes(input.state))throw new CandidateActionError(400,'Choose an email status.');
    query=query.eq('work_state',input.state);
  }
  if (input.candidateId) query = query.eq('candidate_id', mailId(input.candidateId));
  if (input.direction) {
    if (!['incoming', 'outgoing'].includes(input.direction)) throw new CandidateActionError(400, 'Choose incoming or outgoing mail.');
    query = query.eq('direction', input.direction);
  }
  const result = await query.order('received_at', { ascending: false }).order('id').range((page - 1) * size, page * size - 1);
  emailDb(result.error);
  return { messages: (result.data ?? []) as RecruitmentEmail[], total: result.count ?? 0 };
}
export async function syncEmails(db: SupabaseClient, orgId: string, id: unknown, mail: Mail = ZohoMailService) {
  return locked(db, orgId, id, async c => {
    try {
      if (!c.active || !c.folder_id || !c.since_date) throw new CandidateActionError(409, 'Choose a folder and starting date in mailbox settings.');
      const g = grant(c, db);
      const folders = await mail.listFolders({ grant: g }, c.address);
      if (!folders.some(f => f.folderId === c.folder_id)) throw new CandidateActionError(409, 'The selected folder is no longer available. Choose it again.');
      let added=0, complete=false, next=1;
      // shortcut: Zoho offset pages can shift; always read newest mail before continuing the historical pass.
      for(const offset of [...new Set([1,c.email_scan_start||1])]) {
        const page=await mail.listPage({grant:g},{address:c.address,folderId:c.folder_id,start:offset,limit:30});
        const items=page.items.filter(m=>m.folderId===c.folder_id&&new Date(m.sentAt)>=new Date(c.since_date!)&&z.string().email().safeParse(m.fromAddress).success&&!c.addresses.some(a=>a.toLowerCase()===m.fromAddress.toLowerCase()))
          .map(m=>({message_id:m.messageId,thread_id:m.threadId,folder_id:m.folderId,sender:m.fromAddress,recipient:c.address,subject:m.subject.slice(0,500),body:htmlToText(m.summary,2000),received_at:m.sentAt}));
        const saved=await db.rpc('recruitment_ingest_mail',{p_org:orgId,p_connection:c.id,p_items:items});emailDb(saved.error);added+=Number(saved.data)||0;
        complete=page.fetched<30||page.items.some(m=>new Date(m.sentAt)<new Date(c.since_date!));
        next=complete?1:offset+page.fetched;
      }
      const saved=await db.from(MAIL_CONNECTIONS).update({email_scan_start:next,email_last_synced_at:new Date().toISOString(),email_last_error:null}).eq('organization_id',orgId).eq('id',c.id);emailDb(saved.error);
      return {added,complete};
    } catch(error) {
      await db.from(MAIL_CONNECTIONS).update({email_last_synced_at:new Date().toISOString(),email_last_error:error instanceof CandidateActionError?error.message:'Could not sync Zoho Mail. Check the connection and retry.'}).eq('organization_id',orgId).eq('id',c.id);
      throw error;
    }
  });
}
export async function readEmail(db: SupabaseClient, orgId: string, id: unknown, mail: Mail = ZohoMailService) {
  const m = await row(db, orgId, id);
  if (!m.body_loaded && m.direction === 'incoming') {
    const c = await connection(db, orgId, m.connection_id);
    if (!c.active) throw new CandidateActionError(409, 'Resume the mail connection before reading new content.');
    const body = await mail.getMessageContentWithGrant(m.message_id!, m.folder_id, grant(c, db), c.address);
    const updated = await db.from(TABLE).update({ body: structuredEmailText(body.content), body_loaded: true, updated_at: new Date().toISOString() })
      .eq('organization_id', orgId).eq('id', m.id).select(COLUMNS).single();
    emailDb(updated.error);
    Object.assign(m, updated.data);
  }
  const related = await db.from(TABLE).select(COLUMNS).eq('organization_id', orgId).eq('connection_id', m.connection_id)
    .eq('thread_id', m.thread_id || m.message_id || m.id).order('received_at').limit(100);
  emailDb(related.error);
  const req = await db.from('recruitment_requisitions').select('id').eq('organization_id', orgId).eq('source_mail_id', m.id).maybeSingle();
  emailDb(req.error);
  return { message: m, thread: (related.data ?? []) as RecruitmentEmail[], requisitionId: req.data?.id ?? null };
}
const Draft = z.object({ id: z.string().uuid(), connectionId: z.string().uuid(), candidateId: z.string().uuid().optional(), replyToId: z.string().uuid().optional(),
  subject: z.string().trim().min(1).max(250).regex(/^[^\r\n]+$/), body: z.string().trim().min(1).max(20_000) });
async function candidateRecipient(db: SupabaseClient, orgId: string, candidateId: string) {
  const result = await db.from('candidates').select('id, email, blacklisted_at').eq('organization_id', orgId).eq('id', candidateId).maybeSingle();
  emailDb(result.error);
  if (!result.data || !z.string().email().safeParse(result.data.email).success) throw new CandidateActionError(400, 'This candidate needs a valid email address on their record.');
  if (result.data.blacklisted_at) throw new CandidateActionError(409, 'This candidate is blacklisted. No email will be sent.');
  if (!await canContactCandidate(db, orgId, candidateId)) throw new CandidateActionError(409, 'This candidate cannot be contacted.');
  return String(result.data.email).trim().toLowerCase();
}
export async function saveEmailDraft(db: SupabaseClient, orgId: string, userId: string, input: unknown) {
  const parsed = Draft.safeParse(input);
  if (!parsed.success || Boolean(parsed.data.candidateId) === Boolean(parsed.data.replyToId)) throw new CandidateActionError(400, 'Choose a candidate or an email to reply to, and enter a subject and message.');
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
    } else recipient = await candidateRecipient(db, orgId, d.candidateId!);
    if (!z.string().email().safeParse(recipient).success) throw new CandidateActionError(400, 'The recipient address is not valid.');
    const existing = await db.from(TABLE).select(COLUMNS).eq('organization_id', orgId).eq('id', d.id).maybeSingle();
    emailDb(existing.error);
    if (existing.data && (existing.data.status !== 'draft' || existing.data.created_by !== userId || existing.data.connection_id !== c.id)) throw new CandidateActionError(409, 'This draft cannot be edited. Refresh the email list.');
    const values = { candidate_id: candidateId, sender: c.address, recipient, subject: d.subject, body: d.body, body_loaded: true,
      reply_to_id: d.replyToId ?? null, thread_id: threadId, updated_at: new Date().toISOString() };
    const saved = existing.data
      ? await db.from(TABLE).update(values).eq('organization_id', orgId).eq('id', d.id).eq('status', 'draft').select(COLUMNS).single()
      : await db.from(TABLE).insert({ ...values, id: d.id, organization_id: orgId, connection_id: c.id, direction: 'outgoing', status: 'draft', created_by: userId }).select(COLUMNS).single();
    emailDb(saved.error);
    return { message: saved.data as RecruitmentEmail };
  });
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
    const blocked = await db.from('candidates').select('id').eq('organization_id', orgId).ilike('email', m.recipient.replace(/[\\%_]/g, '\\$&')).not('blacklisted_at', 'is', null).limit(1);
    emailDb(blocked.error);
    if (blocked.data?.length) throw new CandidateActionError(409, 'This email address belongs to a blacklisted candidate. No email will be sent.');
    const matches = await db.rpc('candidate_identity_matches',{p_org:orgId,p_profile:{email:m.recipient}});
    emailDb(matches.error);
    for (const personId of matches.data ?? []) {
      if (!await canContactCandidate(db, orgId, personId)) throw new CandidateActionError(409, 'This candidate cannot be contacted.');
    }
    const reply = m.reply_to_id ? await row(db, orgId, m.reply_to_id) : null;
    if (reply && (reply.connection_id !== c.id || reply.direction !== 'incoming' || reply.sender !== m.recipient)) throw new CandidateActionError(409, 'The reply destination changed. Create a fresh draft.');
    const { outreach } = await loadRecruitmentConfig(db, orgId);
    if (!action && !channelEnabled(outreach,'mailbox_message','email')) throw new CandidateActionError(409,'Mailbox emails are disabled in HR Configs.');
    const template = outreach.templates.find(t => t.id === 'email_mailbox_message');
    const html = emailLayout(outreach.companyName, m.subject, textHtml(m.body), [action ?? { url: `mailto:${c.address}`, label: template?.buttonLabel || 'Reply to recruitment' }]);
    const g = grant(c, db);
    const now = new Date().toISOString();
    const claimed = await db.from(TABLE).update({ status: 'sending', attempted_at: now, updated_at: now, last_error: null })
      .eq('organization_id', orgId).eq('id', m.id).eq('status', 'draft').select('id');
    emailDb(claimed.error);
    if (!claimed.data?.length) throw new CandidateActionError(409, 'This email is already being sent.');
    let sent: { messageId: string | null; threadId: string | null };
    try {
      sent = await mail.sendMessageWithGrant(g, { from: c.address, to: m.recipient, subject: m.subject, body: html, html: true, ...(reply ? { replyMessageId: reply.message_id! } : {}) });
    } catch (error) {
      const rejected = error instanceof ZohoMailSendError && error.rejected;
      const result = await db.from(TABLE).update({ status: rejected ? 'failed' : 'unknown', last_error: rejected ? 'Zoho refused the email. Check the address and sending permissions.' : 'Sending was not confirmed. Check Sent in Zoho before retrying.', updated_at: new Date().toISOString() }).eq('organization_id', orgId).eq('id', m.id).select(COLUMNS).single();
      emailDb(result.error); return { message: result.data as RecruitmentEmail };
    }
    const saved = await db.from(TABLE).update({ status: 'sent', message_id: sent.messageId, thread_id: sent.threadId || m.thread_id || sent.messageId,
      last_error: null, received_at: now, updated_at: new Date().toISOString() }).eq('organization_id', orgId).eq('id', m.id).select(COLUMNS).single();
    // A storage failure leaves "sending"; a repeated Send must never repeat the external POST.
    emailDb(saved.error);
    return { message: saved.data as RecruitmentEmail };
  });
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
