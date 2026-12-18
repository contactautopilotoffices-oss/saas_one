import { livePage, resolveMail, mailFailure } from '@/backend/lib/candidates/live-mail';
import { after, NextResponse } from 'next/server';
import { analyseMail, extractMailProfiles, importMailAttachments, mailWorkDetails, processMailTasks, publishMailProfile, replyDraft, writeEmail, updateMailWork } from '@/backend/lib/candidates/email-work';
import { connection, MAIL_CONNECTIONS, mailId } from '@/backend/lib/candidates/resume-mail';
import { draftDetails, emailConnections, emailToRequisition, listEmails, readEmail, resolveEmailSend, saveEmailDraft, scheduleEmail, sendEmail, syncEmails, unscheduleEmail } from '@/backend/lib/candidates/email';
import { connectRecruitmentMailbox } from '@/backend/lib/candidates/resume-mail-oauth';
import { discardDraft, draftFileList, draftUploadUrl, emailAttachmentFile, emailAttachments, mailPeople, manageEmail, readyCvs, registerDraftFile, removeDraftFile } from '@/backend/lib/candidates/mailbox';
import {configureInbox} from '@/backend/lib/candidates/resume-mail';
import { actorFor, errorResponse, rateLimited, readJson, requireCandidateAccess } from '../_lib/auth';

export const runtime = 'nodejs';
export const maxDuration = 300;
export async function GET(request: Request) {
  const p = new URL(request.url).searchParams;
  const auth = await requireCandidateAccess(p.get('orgId'));
  if (auth.error) return auth.error;
  const limited = rateLimited('email-read', auth.user.id, { maxRequests: 90, windowMs: 60_000 });
  if (limited) return limited;
  try {
    if (p.get('view')==='messages' && p.get('live')) {
      const c=await connection(auth.admin,auth.orgId,p.get('connectionId'));
      try {
        return NextResponse.json(await livePage(auth.admin,c,p),{headers:{'Cache-Control':'no-store'}});
      } catch(e) {
        mailFailure('list');
        return errorResponse(e,'Zoho Mail is unavailable. Refresh to try again.');
      }
    }
    if(p.get('view')==='message'){
      const id=await resolveMail(auth.admin,auth.orgId,p.get('id'));
      const [detail,work]=await Promise.all([readEmail(auth.admin,auth.orgId,id,undefined,true),mailWorkDetails(auth.admin,auth.orgId,id)]);
      return NextResponse.json({...detail,...work},{headers:{'Cache-Control':'no-store'}});
    }
    if (p.get('view') === 'attachment') {
      const file = await emailAttachmentFile(auth.admin, auth.orgId, p.get('id'), p.get('attachmentId'));
      const plain = file.name.replace(/[^\x20-\x7e]|["\\]/g, '_');
      const preview=p.get('preview')==='1' && file.bytes.subarray(0,5).toString()==='%PDF-';
      if(preview) return new NextResponse(new Uint8Array(file.bytes),{headers:{'Content-Type':'application/pdf','Content-Disposition':'inline','X-Content-Type-Options':'nosniff','Cache-Control':'no-store','Content-Security-Policy':"default-src 'none'; frame-ancestors 'self'"}});
      return new NextResponse(new Uint8Array(file.bytes), { headers: { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
        'Content-Disposition': `attachment; filename="${plain}"; filename*=UTF-8''${encodeURIComponent(file.name)}` } });
    }
    const result = p.get('view') === 'attachments' ? await emailAttachments(auth.admin, auth.orgId, p.get('id'))
      : p.get('view') === 'people' ? await mailPeople(auth.admin, auth.orgId, p.get('q'))
      : p.get('view') === 'ready-cvs' ? await readyCvs(auth.admin, auth.orgId)
      : p.get('view') === 'draft' ? await draftDetails(auth.admin, auth.orgId, auth.user.id, p.get('id'))
      : p.get('view') === 'draft-files' ? await draftFileList(auth.admin, auth.orgId, auth.user.id, p.get('id'))
      : p.get('view') === 'messages' ? await listEmails(auth.admin, auth.orgId, p.get('connectionId'), { page: p.get('page'), pageSize:p.get('pageSize'),candidateId: p.get('candidateId'), direction: p.get('direction'),status:p.get('status'),folder:p.get('folder'),q:p.get('q'),from:p.get('from'),to:p.get('to'),state:p.get('state'),scope:p.get('scope'),userId:auth.user.id })
      : await emailConnections(auth.admin, auth.orgId, auth.user.id);
    return NextResponse.json(result, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) { mailFailure('read'); return errorResponse(error, 'Could not read the email. Check the mailbox connection and retry.'); }
}
export async function POST(request: Request) {
  const body = await readJson(request);
  if (body instanceof NextResponse) return body;
  const auth = await requireCandidateAccess(body.orgId);
  if (auth.error) return auth.error;
  const limited = rateLimited('email-write', auth.user.id, { maxRequests: 20, windowMs: 60_000 });
  if (limited) return limited;
  try {
    const { admin, orgId, user } = auth;
    let result: unknown;
    switch (body.action) {
      case 'connect-send': result = await connectRecruitmentMailbox(admin, orgId, user.id, request.url, true, body.reconnect === true); break;
      case 'sync': await configureInbox(admin,orgId,body.connectionId); result = await syncEmails(admin, orgId, body.connectionId); after(async()=>{await processMailTasks(admin,orgId,mailId(body.connectionId));}); break;
      case 'create-task': {
        const id=mailId(await resolveMail(admin,orgId,body.id));
        const created=await admin.rpc('recruitment_mail_task',{p_org:orgId,p_id:id});
        if(created.error)throw created.error;
        result=await mailWorkDetails(admin,orgId,id);
        break;
      }
      case 'analyse': result=await analyseMail(admin,orgId,body.id,undefined,true); break;
      case 'work': result=await updateMailWork(admin,orgId,body); break;
      case 'write-email': result = await writeEmail(admin, orgId, body); break;
      case 'reply-draft': result=await replyDraft(admin,orgId,body.id); break;
      case 'extract-profile': result=await extractMailProfiles(admin,orgId,body.id); break;
      case 'publish-profile': result=await publishMailProfile(admin,orgId,user.id,body.id,body.version,body.fields); break;
      case 'dismiss-profile': {
        const saved=await admin.from('recruitment_mail_profiles').update({state:'dismissed'}).eq('organization_id',orgId).eq('id',mailId(body.id)).eq('state','review');
        if(saved.error)throw saved.error;result={ok:true};break;
      }
      case 'import-batch': {
        if(!Array.isArray(body.ids)||!body.ids.length||body.ids.length>5) return NextResponse.json({error:'Choose up to five emails per batch.'},{status:400});
        let imported=0,failed=0,duplicates=0;
        for(const ref of new Set(body.ids)){
          try {
            const id=await resolveMail(admin,orgId,ref);
            const r=await importMailAttachments(admin,orgId,{id:user.id,email:user.email??null},id,true);
            imported+=r.imported;
            if('duplicates' in r) duplicates+=r.duplicates;
            if('failed' in r && r.failed) failed++;
          } catch { failed++; mailFailure('cv-import'); }
        }
        result={imported,failed,duplicates};
        if(imported) after(async()=>{const {processResumeText}=await import('@/backend/lib/candidates/resume-text');const {processResumeExtraction}=await import('@/backend/lib/candidates/resume-extract');await processResumeText(admin,admin.storage.from('candidate-resumes'),orgId);await processResumeExtraction(admin,orgId);});
        break;
      }
      case 'import-attachments': {
        result=await importMailAttachments(admin,orgId,{id:user.id,email:user.email??null},body.id,true);
        after(async()=>{const {processResumeText}=await import('@/backend/lib/candidates/resume-text');const {processResumeExtraction}=await import('@/backend/lib/candidates/resume-extract');await processResumeText(admin,admin.storage.from('candidate-resumes'),orgId);await processResumeExtraction(admin,orgId);});break;
      }
      case 'auto-sync': {
        const c=await connection(admin,orgId,body.connectionId);
        if(typeof body.enabled!=='boolean')return NextResponse.json({error:'Choose an automatic sync setting.'},{status:400});
        const saved=await admin.from(MAIL_CONNECTIONS).update({email_auto_sync:body.enabled}).eq('organization_id',orgId).eq('id',c.id);
        if(saved.error)throw saved.error;result={ok:true};break;
      }
      case 'draft': result = await saveEmailDraft(admin, orgId, user.id, body); break;
      case 'send': result = await sendEmail(admin, orgId, user.id, body.id, body.reviewedAt); break;
      case 'resolve': result = await resolveEmailSend(admin, orgId, user.id, body.id, body.resolution); break;
      case 'schedule': result = await scheduleEmail(admin, orgId, user.id, body.id, body.sendAt); break;
      case 'unschedule': result = await unscheduleEmail(admin, orgId, user.id, body.id); break;
      case 'manage': result = await manageEmail(admin, orgId, { id: await resolveMail(admin,orgId,body.id), change: body.change, archived:body.archived===true }); break;
      case 'remove-file': result = await removeDraftFile(admin, orgId, user.id, { draftId: body.draftId, fileId: body.fileId }); break;
      case 'file-upload': result = await draftUploadUrl(admin, orgId, user.id, { draftId: body.draftId, connectionId: body.connectionId, size: body.size }); break;
      case 'file-added': result = await registerDraftFile(admin, orgId, user.id, { draftId: body.draftId, connectionId: body.connectionId, path: body.path, name: body.name, type: body.type }); break;
      case 'discard': result = await discardDraft(admin, orgId, user.id, { draftId: body.draftId }); break;
      case 'requisition': result = await emailToRequisition(admin, orgId, await actorFor(admin, user), body.id, body.fields); break;
      default: return NextResponse.json({ error: 'Choose an email action.' }, { status: 400 });
    }
    return NextResponse.json(result);
  } catch (error) { return errorResponse(error, 'Could not complete the email action. Refresh before trying again.'); }
}
