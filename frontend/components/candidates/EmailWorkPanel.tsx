'use client';
import React,{useState} from 'react';
import type {EmailProfile,EmailWork} from '@/backend/lib/candidates/email-work';
import type {CandidateInput,CandidateRecord} from '@/backend/lib/candidates/types';
import RecordForm from './RecordForm';
import {api} from './api';
import {BTN_PRIMARY,BTN_SECONDARY,FIELD,Tag} from './ui';

export default function EmailWorkPanel({orgId,messageId,work,profiles,userId,busy,onAction,onRefresh,onReply}:{
  orgId:string;messageId:string;work:EmailWork|null;profiles:EmailProfile[];userId:string;busy:boolean;
  onAction:(action:string,input:Record<string,unknown>)=>Promise<unknown>;onRefresh:()=>void;onReply:(body:string)=>void;
}) {
  const [review,setReview]=useState<EmailProfile|null>(null),[snoozeUntil,setSnoozeUntil]=useState('');
  const action=async(name:string,input:Record<string,unknown>={})=>{const r=await onAction(name,{id:messageId,...input});if(r)onRefresh();return r;};
  const patch=(input:Record<string,unknown>)=>work&&action('work',{id:work.id,version:work.version,...input});
  return <section aria-label="Email assistant" className="space-y-3 border-b border-border bg-surface-elevated p-4 text-sm">
    <div className="flex flex-wrap items-center gap-2"><h4 className="font-semibold">Email assistant</h4>{work&&<><Tag tone={['urgent','important'].includes(work.priority)?'warn':'neutral'}>{work.priority}</Tag><span className="text-xs text-text-secondary">{work.owner_name??'Unassigned'} · {work.state}</span></>}</div>
    {work?.ai_summary?<><p>{work.ai_summary}</p><p className="text-xs text-text-secondary">{work.ai_reason}</p>{work.ai_evidence&&<details className="text-xs"><summary className="cursor-pointer">Why this was flagged</summary><blockquote className="mt-2 border-l-2 border-primary pl-3">{work.ai_evidence}</blockquote></details>}{work.ai_due_at&&<p className="text-xs">Suggested deadline: {new Date(work.ai_due_at).toLocaleString('en-IN')}</p>}</>:<p className="text-text-secondary">{work?.ai_status==='working'?'AI is reading this email.':'AI summary is pending.'}</p>}
    {work?.ai_error&&<p role="status" className="text-error">{work.ai_error}</p>}
    <div className="flex flex-wrap gap-2">
      <button className={BTN_SECONDARY} disabled={busy} onClick={()=>void action('analyse')}>Analyse email</button>
      <button className={BTN_SECONDARY} disabled={busy} onClick={async()=>{const r=await action('reply-draft') as {body:string}|null;if(r)onReply(r.body);}}>Draft reply with AI</button>
      <button className={BTN_SECONDARY} disabled={busy} onClick={()=>void action('extract-profile')}>Extract candidate profiles</button>
      <button className={BTN_SECONDARY} disabled={busy} onClick={()=>void action('import-attachments')}>Import attached resumes</button>
    </div>
    {work&&<div className="flex flex-wrap items-center gap-2">
      <label className="text-xs">Status<select aria-label="Email work status" className={FIELD} disabled={busy} value={work.state} onChange={e=>{if(e.target.value==='snoozed')return;void patch({state:e.target.value});}}>{['open','waiting','done','snoozed'].map(s=><option key={s} disabled={s==='snoozed'&&work.state!=='snoozed'}>{s}</option>)}</select></label>
      <label className="text-xs">Priority<select aria-label="Email priority" className={FIELD} disabled={busy} value={work.priority} onChange={e=>void patch({priority:e.target.value})}>{['urgent','important','normal','low'].map(s=><option key={s}>{s}</option>)}</select></label>
      <button className={BTN_SECONDARY} disabled={busy} onClick={()=>void patch({starred:!work.starred})}>{work.starred?'Unstar':'Star'}</button>
      <button className={BTN_SECONDARY} disabled={busy} onClick={()=>void patch({unread:!work.unread})}>{work.unread?'Mark read':'Mark unread'}</button>
      <button className={BTN_SECONDARY} disabled={busy||work.owner_id===userId} onClick={()=>void patch({ownerId:userId})}>Assign to me</button>
      <button className={BTN_SECONDARY} disabled={busy||!work.owner_id} onClick={()=>void patch({ownerId:null})}>Unassign</button>
      <label className="text-xs">Snooze until<input aria-label="Snooze email until" type="datetime-local" value={snoozeUntil} onChange={e=>setSnoozeUntil(e.target.value)} className={FIELD}/></label>
      <button className={BTN_SECONDARY} disabled={busy||!snoozeUntil||!Number.isFinite(Date.parse(snoozeUntil))} onClick={()=>void patch({state:'snoozed',snoozedUntil:new Date(snoozeUntil).toISOString()})}>Snooze</button>
    </div>}
    {!!profiles.length&&<div className="space-y-2 border-t border-border pt-3"><h5 className="font-semibold">Candidate review</h5>{profiles.map(p=><div key={p.id} className="flex flex-wrap items-center gap-2">{p.file_id&&<a className="text-primary underline" target="_blank" rel="noopener noreferrer" href={`/api/candidates/resumes/${encodeURIComponent(p.file_id)}?orgId=${encodeURIComponent(orgId)}&inline=1`}>Open resume</a>}<span>{p.fields.fullName||'Unnamed candidate'} · {p.file_id?'Resume':'Email'} · {p.state}</span>{p.state==='review'&&<><button className={BTN_PRIMARY} disabled={busy} onClick={()=>setReview(p)}>Review profile</button><button className={BTN_SECONDARY} disabled={busy} onClick={()=>void action('dismiss-profile',{id:p.id})}>Dismiss</button></>}</div>)}<p className="text-xs text-text-secondary">HR checks and corrects these details before adding them to Candidates. Existing profiles are matched by email and phone.</p></div>}
    {review&&<RecordForm key={review.id+':'+review.version} orgId={orgId} record={null} open onClose={()=>setReview(null)} title="Review email candidate" draftKey={`email-profile:${review.id}:${review.version}`} initialInput={review.fields} create={async(fields:CandidateInput)=>api<{record:CandidateRecord}>('/api/candidates/email',{json:{orgId,action:'publish-profile',id:review.id,version:review.version,fields}})} onSaved={()=>{setReview(null);onRefresh();}}/>}
  </section>;
}
