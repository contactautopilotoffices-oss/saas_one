import type { SupabaseClient } from '@supabase/supabase-js';
import { ZohoMailService } from '@/backend/services/zohoMailService';
import { emailDb, purgeDraftFiles, row } from './email';
import { CandidateActionError } from './records';
import { connection, grant } from './resume-mail';

/*
 * Mailbox stage 1 (owner 2026-12-17): the reads the new Email screen needs on top of the synced inbox —
 * an email's attachments (listed and downloaded through the mailbox's own Zoho grant), people to write to,
 * and the "CVs ready to add" list built from the profile drafts the inbox already prepares.
 */

const MAX_DOWNLOAD_BYTES = 25 * 1024 * 1024;

export interface MailAttachment { id: string; name: string; size: number }
export async function emailAttachments(db: SupabaseClient, orgId: string, id: unknown): Promise<{ attachments: MailAttachment[] }> {
  const message = await row(db, orgId, id);
  if (!message.sender) throw new CandidateActionError(404, 'Email removed.');
  if (!message.message_id) return { attachments: [] };
  const c = await connection(db, orgId, message.connection_id);
  const list = await ZohoMailService.listAttachmentsWithGrant(message.message_id, grant(c, db), c.address, message.folder_id ?? undefined);
  return { attachments: list.map(a => ({ id: a.attachmentId, name: a.attachmentName, size: a.attachmentSize })) };
}
export async function emailAttachmentFile(db: SupabaseClient, orgId: string, id: unknown, attachmentId: unknown) {
  if (typeof attachmentId !== 'string' || !attachmentId.trim() || attachmentId.length > 200) throw new CandidateActionError(400, 'Choose an attachment.');
  const message = await row(db, orgId, id);
  if (!message.sender || !message.message_id || !message.folder_id) throw new CandidateActionError(404, 'This email has no attachments to download.');
  const c = await connection(db, orgId, message.connection_id);
  const g = grant(c, db);
  // Only an attachment Zoho lists on this email can be fetched, so a forged id cannot reach another message.
  const listed = (await ZohoMailService.listAttachmentsWithGrant(message.message_id, g, c.address, message.folder_id)).find(a => a.attachmentId === attachmentId);
  if (!listed) throw new CandidateActionError(404, 'That attachment is no longer on this email.');
  if (listed.attachmentSize > MAX_DOWNLOAD_BYTES) throw new CandidateActionError(413, 'This attachment is over 25 MB. Open it in Zoho Mail.');
  const bytes = await ZohoMailService.downloadAttachmentWithGrant(message.message_id, attachmentId, g, c.address, { folderId: message.folder_id, maxBytes: MAX_DOWNLOAD_BYTES });
  return { name: listed.attachmentName, bytes };
}

export interface MailPerson { name: string; email: string; kind: 'team' | 'candidate' | 'contact'; detail: string }
const like = (q: string) => '%' + q.replace(/[\\%_,()"]/g, '') + '%';
/**
 * People to write to. The owner approved (2026-12-17) that everyone who uses the mailbox may see colleagues'
 * name, email and department — nothing more is returned for them.
 */
export async function mailPeople(db: SupabaseClient, orgId: string, query: unknown): Promise<{ people: MailPerson[] }> {
  const q = typeof query === 'string' ? query.trim() : '';
  if (q.length < 2) return { people: [] };
  if (q.length > 100) throw new CandidateActionError(400, 'Use a shorter search.');
  const p = like(q);
  const [team, candidates, contacts] = await Promise.all([
    db.from('recruitment_interviewer_directory').select('name,email,department').eq('organization_id', orgId).eq('available', true)
      .not('email', 'is', null).or(`name.ilike.${p},email.ilike.${p}`).order('name').limit(6),
    db.from('candidates').select('full_name,email').eq('organization_id', orgId).is('merged_into', null).is('blacklisted_at', null)
      .not('email', 'is', null).or(`full_name.ilike.${p},email.ilike.${p}`).limit(5),
    db.from('recruitment_mail_messages').select('sender').eq('organization_id', orgId).eq('direction', 'incoming')
      .ilike('sender', p).order('received_at', { ascending: false }).limit(20),
  ]);
  // The directory view ships with a later migration; without it the lookup still offers candidates and past senders.
  if (team.error && !['42P01', 'PGRST205'].includes(team.error.code ?? '')) emailDb(team.error);
  emailDb(candidates.error); emailDb(contacts.error);
  const seen = new Set<string>(), people: MailPerson[] = [];
  const add = (person: MailPerson) => {
    const key = person.email.trim().toLowerCase();
    if (!key.includes('@') || seen.has(key)) return;
    seen.add(key); people.push({ ...person, email: key });
  };
  for (const t of team.data ?? []) add({ name: t.name || t.email, email: t.email, kind: 'team', detail: t.department || 'Team' });
  for (const c of candidates.data ?? []) add({ name: c.full_name || c.email, email: c.email, kind: 'candidate', detail: 'Candidate' });
  for (const m of contacts.data ?? []) {
    const match = String(m.sender).match(/^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/);
    add({ name: match?.[1].trim() || (match?.[2] ?? m.sender), email: match?.[2] ?? m.sender, kind: 'contact', detail: 'Emailed you before' });
  }
  return { people: people.slice(0, 10) };
}

export interface ReadyCv {
  id: string; version: number; state: 'review' | 'published'; fields: Record<string, unknown>; candidateId: string | null;
  messageId: string; connectionId: string; sender: string; subject: string; receivedAt: string; fileId: string | null; fileName: string | null;
}
/** Profile drafts waiting for HR, newest first, plus the ones added in the last 30 days so HR can see what was done. */
export async function readyCvs(db: SupabaseClient, orgId: string, page=1) {
  if(!Number.isInteger(page)||page<1||page>100000) throw new CandidateActionError(400,'Choose a valid candidate page.');
  const since = new Date(Date.now() - 30 * 86_400_000).toISOString();
  const result = await db.from('recruitment_mail_profiles')
    .select('id,version,state,fields,candidate_id,file_id,message_id,created_at,reviewed_at,message:recruitment_mail_messages(connection_id,sender,subject,received_at),file:candidate_resume_files(file_name)',{count:'exact'})
    .eq('organization_id', orgId).or(`state.eq.review,and(state.eq.published,reviewed_at.gte."${since}")`)
    .order('state',{ascending:false}).order('created_at', { ascending: false }).order('id').range((page-1)*50,page*50-1);
  emailDb(result.error);
  const pagePending=(result.data??[]).filter(r=>r.state==='review').length;
  let pending=(page-1)*50+pagePending;
  if ((page>1 && !pagePending) || (pagePending===50 && (result.count??0)>page*50)) {
    const count=await db.from('recruitment_mail_profiles').select('id',{head:true,count:'exact'}).eq('organization_id',orgId).eq('state','review');
    emailDb(count.error);
    pending=count.count??0;
  }
  const one = <T,>(v: T | T[] | null): T | null => Array.isArray(v) ? v[0] ?? null : v;
  return { pending,total:result.count??0, items: (result.data ?? []).map(r => {
    const m = one(r.message as unknown as { connection_id: string; sender: string; subject: string; received_at: string } | null);
    const f = one(r.file as unknown as { file_name: string } | null);
    return { id: r.id, version: r.version, state: r.state as ReadyCv['state'], fields: (r.fields ?? {}) as Record<string, unknown>, candidateId: r.candidate_id,
      messageId: r.message_id, connectionId: m?.connection_id ?? '', sender: m?.sender ?? '', subject: m?.subject ?? '', receivedAt: m?.received_at ?? r.created_at,
      fileId: r.file_id, fileName: f?.file_name ?? null };
  }) };
}

/*
 * Mailbox stage 2 (owner 2026-12-17): change an email in Zoho itself. Needs a mailbox connected with the extra
 * Zoho permission (can_manage, set when the mailbox is reconnected for sending); without it the screen offers Reconnect.
 */
export type ManageAction = 'archive' | 'delete' | 'spam' | 'not-spam' | 'inbox' | 'read' | 'unread' | 'flag' | 'unflag';
const MANAGE: ManageAction[] = ['archive', 'delete', 'spam', 'not-spam', 'inbox', 'read', 'unread', 'flag', 'unflag'];
const zohoFailed = (e: unknown): never => {
  const text = e instanceof Error ? e.message : String(e);
  if (/INVALID_OAUTHSCOPE|OAUTH_SCOPE|401|403/i.test(text)) throw new CandidateActionError(409, 'Reconnect this mailbox so the app may archive, delete and move its emails.');
  throw new CandidateActionError(502, 'Zoho Mail did not make that change. Try again.');
};
export async function manageEmail(db: SupabaseClient, orgId: string, input: { id?: unknown; change?: unknown; archived?: boolean }) {
  const action = MANAGE.find(a => a === input.change);
  if (!action) throw new CandidateActionError(400, 'Choose what to do with this email.');
  if (typeof input.id !== 'string' || !uuid.test(input.id)) throw new CandidateActionError(400, 'Choose an email.');
  const found = await db.from('recruitment_mail_messages').select('id,connection_id,message_id,folder_id,sender').eq('organization_id', orgId).eq('id', input.id).maybeSingle();
  if (found.error && ['42703', 'PGRST204'].includes(found.error.code ?? '')) throw new CandidateActionError(409, 'Reconnect this mailbox so the app may archive, delete and move its emails.');
  emailDb(found.error);
  if (!found.data) throw new CandidateActionError(404, 'That email is no longer here.');
  const message = found.data as { id: string; connection_id: string; message_id: string | null; folder_id: string | null; sender: string };
  if (!message.sender) throw new CandidateActionError(404, 'Email removed.');
  if (!message.message_id) throw new CandidateActionError(409, 'This email is not in Zoho yet.');
  const c = await connection(db, orgId, message.connection_id);
  if (!(c as unknown as { can_manage?: boolean }).can_manage) throw new CandidateActionError(409, 'Reconnect this mailbox so the app may archive, delete and move its emails.');
  const g = grant(c, db);
  const ids = [message.message_id];
  let local: Record<string, unknown> = {};
  // Zoho's folder ids, so the stored folder stays right after a move (delete and attachments need it).
  const folderOf = async (kind: string) => (await ZohoMailService.listFoldersWithGrant(g, c.address)).find(f => f.folderType.toLowerCase() === kind)?.folderId;
  try {
    if (action === 'read' || action === 'unread') {
      await ZohoMailService.updateMessagesWithGrant(g, c.address, ids, { mode: action === 'read' ? 'markAsRead' : 'markAsUnread' });
    } else if (action === 'flag' || action === 'unflag') {
      await ZohoMailService.updateMessagesWithGrant(g, c.address, ids, { mode: 'setFlag', flagid: action === 'flag' ? 'important' : 'flag_not_set' });
    } else if (action === 'archive') {
      await ZohoMailService.updateMessagesWithGrant(g, c.address, ids, { mode: 'archiveMails' });
    } else if (action === 'spam' || action === 'not-spam') {
      await ZohoMailService.updateMessagesWithGrant(g, c.address, ids, { mode: action === 'spam' ? 'markAsSpam' : 'markAsNotSpam' });
      const folder = await folderOf(action === 'spam' ? 'spam' : 'inbox');
      if(folder) local={folder_id:folder};
    } else if (action === 'inbox') {
      if (input.archived) {
        // Unarchive returns it to the folder it came from; the next sync records which one.
        await ZohoMailService.updateMessagesWithGrant(g, c.address, ids, { mode: 'unArchiveMails' });
      } else {
        const inbox = await folderOf('inbox');
        if (!inbox) throw new CandidateActionError(409, 'Zoho did not show an Inbox for this mailbox.');
        await ZohoMailService.updateMessagesWithGrant(g, c.address, ids, { mode: 'moveMessage', destfolderId: inbox });
        local = { folder_id: inbox };
      }
    } else {
      if (!message.folder_id) throw new CandidateActionError(409, 'This email has no Zoho folder to delete it from.');
      await ZohoMailService.deleteMessageWithGrant(g, c.address, message.folder_id, message.message_id);
      const trash = await folderOf('trash');
      if(trash) local={folder_id:trash};
    }
  } catch (e) {
    if (e instanceof CandidateActionError) throw e;
    zohoFailed(e);
  }
  if (!Object.keys(local).length) return {ok:true,action};
  const { error } = await db.from('recruitment_mail_messages').update(local).eq('organization_id', orgId).eq('id', message.id);
  emailDb(error);
  return { ok: true, action };
}

/*
 * Files attached while writing (stage 2). Stored privately under the draft's id until it is sent; the browser
 * makes the draft id before the first save, so files can be attached straight away.
 */
const FILES = 'recruitment_mail_files', BUCKET = 'recruitment-mail', MAX_FILE = 25 * 1024 * 1024;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const filesDb = (error: { code?: string; message: string } | null) => {
  if (error && ['42P01', 'PGRST205', '42703', 'PGRST204'].includes(error.code ?? '')) throw new CandidateActionError(503, 'Attachments need the mailbox database update: run 20261217000001_recruitment_mailbox_stage2.sql.');
  emailDb(error);
};
export interface DraftFile { id: string; name: string; size: number }
async function ownDraft(db: SupabaseClient, orgId: string, userId: string, draftId: unknown) {
  if (typeof draftId !== 'string' || !uuid.test(draftId)) throw new CandidateActionError(400, 'Save the email first.');
  const r = await db.from('recruitment_mail_messages').select('created_by,status').eq('organization_id', orgId).eq('id', draftId).maybeSingle();
  emailDb(r.error);
  if (r.data && (r.data.created_by !== userId || r.data.status !== 'draft')) throw new CandidateActionError(409, 'Files can only be changed on your own unsent draft.');
  return draftId;
}
export async function draftFileList(db: SupabaseClient, orgId: string, userId: string, draftId: unknown): Promise<{ files: DraftFile[] }> {
  const id = await ownDraft(db, orgId, userId, draftId);
  const r = await db.from(FILES).select('id,file_name,file_size').eq('organization_id', orgId).eq('draft_id', id).eq('created_by', userId).order('created_at');
  if (r.error && ['42P01', 'PGRST205'].includes(r.error.code ?? '')) return { files: [] };
  filesDb(r.error);
  return { files: (r.data ?? []).map(f => ({ id: f.id, name: f.file_name, size: f.file_size })) };
}
/**
 * Files go straight from the browser to the private bucket through a one-time signed upload, because the server
 * would refuse request bodies over about 4.5 MB. Step 1 checks the limits and hands out the upload; step 2 checks
 * the stored object and records it on the draft.
 */
async function draftUsage(db: SupabaseClient, orgId: string, id: string) {
  const existing = await db.from(FILES).select('file_size').eq('organization_id', orgId).eq('draft_id', id);
  filesDb(existing.error);
  return { count: (existing.data ?? []).length, bytes: (existing.data ?? []).reduce((t, f) => t + Number(f.file_size), 0) };
}
export async function draftUploadUrl(db: SupabaseClient, orgId: string, userId: string, input: { draftId?: unknown; connectionId?: unknown; size?: unknown }) {
  const id = await ownDraft(db, orgId, userId, input.draftId);
  await connection(db, orgId, input.connectionId);
  const size = Number(input.size);
  if (!Number.isInteger(size) || size < 0) throw new CandidateActionError(400, 'Choose a file to attach.');
  if (size > MAX_FILE) throw new CandidateActionError(413, 'Files can be up to 25 MB.');
  const used = await draftUsage(db, orgId, id);
  if (used.count >= 10) throw new CandidateActionError(400, 'An email can carry up to 10 files.');
  if (used.bytes + size > MAX_FILE) throw new CandidateActionError(413, 'Attachments can add up to 25 MB.');
  const path = `${orgId}/${id}/${crypto.randomUUID()}`;
  const signed = await db.storage.from(BUCKET).createSignedUploadUrl(path);
  if (signed.error || !signed.data) throw new CandidateActionError(503, 'Attachments need the mailbox database update: run 20261217000001_recruitment_mailbox_stage2.sql.');
  return { path, token: signed.data.token };
}
export async function registerDraftFile(db: SupabaseClient, orgId: string, userId: string, input: { draftId?: unknown; connectionId?: unknown; path?: unknown; name?: unknown; type?: unknown }) {
  const id = await ownDraft(db, orgId, userId, input.draftId);
  const c = await connection(db, orgId, input.connectionId);
  const path = typeof input.path === 'string' ? input.path : '';
  const object = path.split('/').pop() ?? '';
  // Only a path this draft was given (organisation / draft / random id) can be recorded.
  if (path !== `${orgId}/${id}/${object}` || !uuid.test(object)) throw new CandidateActionError(400, 'Attach the file again.');
  const found = await db.storage.from(BUCKET).list(`${orgId}/${id}`, { search: object, limit: 1 });
  const size = Number((found.data?.find(f => f.name === object)?.metadata as { size?: number } | undefined)?.size);
  if (found.error || !Number.isFinite(size)) throw new CandidateActionError(409, 'The file did not finish uploading. Attach it again.');
  const used = await draftUsage(db, orgId, id);
  if (size > MAX_FILE || used.count >= 10 || used.bytes + size > MAX_FILE) {
    await db.storage.from(BUCKET).remove([path]);
    throw new CandidateActionError(413, 'Attachments can add up to 25 MB and 10 files.');
  }
  const name = (typeof input.name === 'string' && input.name.trim() ? input.name : 'file').replace(/[\u0000-\u001f\\/]/g, '_').slice(-200);
  const type = typeof input.type === 'string' && /^[\w.+-]+\/[\w.+-]+$/.test(input.type) ? input.type : 'application/octet-stream';
  const saved = await db.from(FILES).insert({ organization_id: orgId, connection_id: c.id, draft_id: id, file_name: name, file_size: size,
    content_type: type, storage_path: path, created_by: userId }).select('id,file_name,file_size').single();
  if (saved.error) { await db.storage.from(BUCKET).remove([path]); filesDb(saved.error); }
  return { file: { id: saved.data!.id, name: saved.data!.file_name, size: saved.data!.file_size } as DraftFile };
}
/** Discard: the person's own unsent draft and its files are deleted. A draft never saved has nothing to delete. */
export async function discardDraft(db: SupabaseClient, orgId: string, userId: string, input: { draftId?: unknown }) {
  const id = await ownDraft(db, orgId, userId, input.draftId);
  await purgeDraftFiles(db, orgId, id);
  const r = await db.from('recruitment_mail_messages').delete().eq('organization_id', orgId).eq('id', id).eq('created_by', userId).eq('status', 'draft');
  emailDb(r.error);
  return { ok: true };
}
export async function removeDraftFile(db: SupabaseClient, orgId: string, userId: string, input: { draftId?: unknown; fileId?: unknown }) {
  const id = await ownDraft(db, orgId, userId, input.draftId);
  if (typeof input.fileId !== 'string' || !uuid.test(input.fileId)) throw new CandidateActionError(400, 'Choose a file.');
  const r = await db.from(FILES).delete().eq('organization_id', orgId).eq('draft_id', id).eq('created_by', userId).eq('id', input.fileId).select('storage_path');
  filesDb(r.error);
  if (r.data?.length) await db.storage.from(BUCKET).remove(r.data.map(f => String(f.storage_path)));
  return { ok: true };
}
