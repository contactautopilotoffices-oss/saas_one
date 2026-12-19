'use client';

import React, { useEffect, useState } from 'react';
import { ArrowLeft, ChevronLeft, ChevronRight, FileText, RefreshCw } from 'lucide-react';
import type { ResumeMailItem } from '@/backend/lib/candidates/resume-mail';
import { api, qs } from '../api';
import { formatDateShort } from '../format';
import { BTN_PRIMARY, BTN_SECONDARY, Spinner } from '../ui';
import { IconButton } from './parts';
import ReadyCvs from './ReadyCvs';

const ENDPOINT='/api/candidates/email';
const labels={pending:'To review',queued:'Importing',imported:'Imported',duplicate:'Already stored',skipped:'Rejected',failed:'Failed'};
type Status=keyof typeof labels;
type Job={id:string;kind:'find'|'import';state:'queued'|'done'|'failed';created_at:string;checked:number;ignored:number;failed:number;attempts:number};
type Result={items:(ResumeMailItem & {processing?:string})[];previouslyPending:number;counts:Partial<Record<Status,number>>;jobs:Job[]};
type Props={
  orgId:string;connectionId:string;initialScan:string;onBack:()=>void;onCount:(n:number)=>void;onOpenEmail:(id:string)=>void;
};

export default function CvReview({orgId,connectionId,initialScan,onBack,onCount,onOpenEmail}:Props) {
  const [ready,setReady]=useState(false);
  const [scan,setScan]=useState(initialScan);
  const [status,setStatus]=useState<Status>('pending');
  const [page,setPage]=useState(1);
  const [selected,setSelected]=useState<Set<string>>(new Set());
  const [result,setResult]=useState<Result|null>(null);
  const [busy,setBusy]=useState(false);
  const [notice,setNotice]=useState('');
  const [error,setError]=useState('');
  const [nonce,setNonce]=useState(0);
  const refresh=()=>setNonce(n=>n+1);
  const url=ENDPOINT+qs({orgId,connectionId,view:'cv-review',status,page,scan});
  useEffect(()=>{
    if (ready || !connectionId) return;
    const ctrl=new AbortController();
    let timer:ReturnType<typeof setTimeout>;
    let retries=0;
    const read=async()=>{
      const r=await api<Result>(url,{signal:ctrl.signal,timeoutMs:15000});
      if (ctrl.signal.aborted) return;
      if (!r.ok) {
        setError(r.error);
        if ((!r.status||r.status===429||r.status>=500) && retries<3) timer=setTimeout(read,5000*2**retries++);
        return;
      }
      if (retries) {setError('');retries=0;}
      const data=r.data;
      setResult(data);
      if (page>1 && !data.items.length) setPage(Math.max(1,Math.ceil((data.counts[status]??0)/50)));
      const running=data.jobs.some(j=>j.state==='queued');
      if (running || data.items.some(row=>row.processing==='Reading résumé')) timer=setTimeout(read,document.hidden||!running?15000:4000);
    };
    void read();
    return ()=>{ctrl.abort();clearTimeout(timer);};
  },[url,nonce,ready,connectionId,page,status]);

  const jobs=result?.jobs.filter(j=>j.kind==='find')??[];
  const current=jobs.find(j=>j.id===scan);
  const rows=result?.items??[];
  const count=result?.counts[status]??0;
  const pending=status==='pending'||status==='failed';
  const selectable=pending||status==='skipped';
  const all=rows.length>0 && rows.every(row=>selected.has(row.id));
  const toggle=(ids:string[],checked:boolean)=>setSelected(previous=>{
    const next=new Set(previous);
    for(const id of ids) { if(checked) next.add(id); else next.delete(id); }
    return next;
  });
  const change=(next:Status,scope=scan)=>{
    setScan(scope);setPage(1);setStatus(next);setSelected(new Set());setNotice('');setError('');setResult(null);refresh();
  };
  const selectAll=async()=>{
    setBusy(true);setError('');
    const response=await api<{ids:string[]}>(url+'&ids=1');
    setBusy(false);
    if (!response.ok) {setError(response.error);return;}
    setSelected(new Set(response.data.ids));
    setNotice('Only files selected now will be included. Later results stay unchecked.');
  };
  const decide=async(decision:'import'|'reject'|'restore')=>{
    setBusy(true);setError('');
    const r=await api<{changed:number}>(ENDPOINT,{json:{orgId,connectionId,action:'review-cvs',status,decision,ids:[...selected]}});
    setBusy(false);
    if (!r.ok) {setError(r.error);return;}
    const n=r.data.changed;
    const verb=decision==='import'?'queued for import':decision==='restore'?'returned to review':'rejected';
    setNotice(n+' '+verb+'.'+(n<selected.size?' Other files had already changed.':'')+
      (n && decision==='import'?' After processing, review the profiles in Candidates ready to add.':''));
    setSelected(new Set());refresh();
  };
  const retry=async(id:string)=>{
    setBusy(true);setError('');
    const r=await api(ENDPOINT,{json:{orgId,connectionId,action:'retry-cvs',id}});
    setBusy(false);
    if(!r.ok) setError(r.error); else change('pending',id);
  };
  const flip=(n:number)=>{setPage(n);setResult(null);};
  return <section aria-label="CV Review" className="flex min-h-0 min-w-0 flex-1 flex-col text-sm">
    <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2">
      <IconButton label="Back to Inbox" onClick={onBack}><ArrowLeft /></IconButton>
      <h2 className="mr-2 font-bold text-text-primary">CV Review</h2>
      {['Attachments to review','Candidates ready to add'].map((name,i)=>
        <button key={name} type="button" aria-pressed={ready===!!i} onClick={()=>setReady(!!i)}
          className={'rounded-lg px-3 py-2 font-semibold '+(ready===!!i?'bg-primary/10 text-primary':'text-text-secondary hover:bg-surface-elevated')}>{name}</button>)}
    </div>
    {ready ? <ReadyCvs orgId={orgId} onCount={onCount} onOpenEmail={onOpenEmail}/> :
    <div className="min-h-0 flex-1 overflow-auto">
      <div className="space-y-3 px-4 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <p className="min-w-44 flex-1 text-text-secondary">Check the filenames or preview a PDF. Only approved files enter the résumé library.</p>
          <select aria-label="Review scope" className="max-w-full rounded-lg border border-border bg-surface p-2" value={scan} disabled={busy} onChange={e=>change('pending',e.target.value)}>
            <option value="">All mailbox attachments</option>
            {jobs.map(j=><option key={j.id} value={j.id}>{j.id===initialScan?'Your search':'Search'} · {new Date(j.created_at).toLocaleString('en-IN')} · {j.checked} checked{j.state==='failed'||j.failed?' · Needs retry':j.state==='queued'?' · Searching':''}</option>)}
          </select>
          <IconButton label="Refresh attachments" disabled={busy} onClick={()=>{setError('');refresh();}}><RefreshCw /></IconButton>
        </div>
        {current && <div role="status" className="flex flex-wrap items-center gap-2 rounded-lg bg-surface-elevated px-3 py-2 text-text-secondary">
          {current.state==='queued' && <Spinner/>}
          <b>{current.state==='done'?'Search complete':current.state==='failed'?'Search paused':current.attempts?'Retrying search':'Checking Zoho'}</b>
          <span>{current.checked} emails checked · {Object.values(result?.counts??{}).reduce((n,v)=>n+v,0)} supported files · {current.ignored} unsupported or oversized · {current.failed} emails failed</span>
          {!!result?.previouslyPending && <span>· {result.previouslyPending} already waiting for review</span>}
          {(current.state==='failed'||(current.failed>0&&current.state==='done')) &&
            <button type="button" className="font-semibold text-primary" disabled={busy} onClick={()=>void retry(current.id)}>Retry search</button>}
        </div>}
        {!scan && jobs.some(j=>j.state==='queued') && <p role="status">Finding attachments in the background…</p>}
        <div className="flex flex-wrap gap-2" role="group" aria-label="Attachment status">
          {(Object.keys(labels) as Status[]).map(k=><button key={k} type="button" aria-pressed={status===k} disabled={busy}
            onClick={()=>change(k)} className={'rounded-full px-3 py-1.5 font-medium '+(status===k?'bg-primary text-white':'bg-surface-elevated text-text-secondary hover:text-text-primary')}>
            {labels[k]} <span className="tabular-nums">{result?.counts[k]??0}</span></button>)}
        </div>
        {notice && <p role="status" className="text-text-secondary">{notice}</p>}
        {error && <p role="alert" className="text-red-700 dark:text-red-300">{error}</p>}
      </div>
      <div className="sticky top-0 z-10 flex flex-wrap items-center gap-2 border-y border-border bg-surface px-4 py-2">
        {selectable && <label className="flex items-center gap-2 font-semibold">
          <input type="checkbox" aria-label="Select this page" disabled={busy||!rows.length} checked={all}
            ref={el=>{if(el)el.indeterminate=!all&&rows.some(i=>selected.has(i.id));}}
            onChange={e=>toggle(rows.map(i=>i.id),e.target.checked)}/>
          {selected.size?selected.size+' selected':'Select page'}</label>}
        {selectable && count>rows.length && selected.size<count &&
          <button type="button" className="font-semibold text-primary" disabled={busy} onClick={()=>void selectAll()}>{count>10000?'Select first 10,000':'Select all '+count}</button>}
        {!!selected.size && <button type="button" disabled={busy} onClick={()=>setSelected(new Set())}>Clear</button>}
        {pending && <button type="button" disabled={!selected.size||busy} className={BTN_SECONDARY} onClick={()=>void decide('reject')}>Reject</button>}
        {selectable && <button type="button" disabled={!selected.size||busy} className={BTN_PRIMARY} onClick={()=>void decide(pending?'import':'restore')}>
          {busy?<Spinner/>:status==='skipped'?'Restore selected':status==='failed'?'Retry selected':'Import selected'}</button>}
        {count>50 && <div className="ml-auto flex items-center gap-1 tabular-nums">
          {(page-1)*50+1}–{Math.min(count,page*50)} of {count}
          <IconButton label="Previous attachments" disabled={page===1||busy} onClick={()=>flip(page-1)}><ChevronLeft/></IconButton>
          <IconButton label="Next attachments" disabled={page*50>=count||busy} onClick={()=>flip(page+1)}><ChevronRight/></IconButton>
        </div>}
      </div>
      {!connectionId && <p className="p-5">Connect a mailbox to find attachments.</p>}
      {connectionId && !result && !error && <p className="p-5"><Spinner/> Loading attachments…</p>}
      {result && !rows.length && <p className="p-8 text-center text-text-secondary">
        {current?.state==='queued'?'Checking for files…':status==='pending'?'No files waiting here. Select emails in your inbox and choose Find CVs.':'No files in this view.'}</p>}
      <ul aria-label="CV attachments">{rows.map(row=><li key={row.id}
        className={'flex items-center gap-3 border-b border-border px-4 py-3 '+(selected.has(row.id)?'bg-primary/5':'hover:bg-surface-elevated')}>
        {selectable && <input type="checkbox" aria-label={'Select '+row.file_name} checked={selected.has(row.id)} disabled={busy} onChange={e=>toggle([row.id],e.target.checked)}/>}
        <FileText size={20} aria-hidden className="hidden shrink-0 text-primary sm:block"/>
        <div className="min-w-0 flex-1">
          <p className="break-words font-semibold text-text-primary">{row.file_name}</p>
          <p className="truncate text-xs text-text-secondary" title={row.sender+' · '+row.subject}>{row.sender} · {row.subject}</p>
          {row.processing && <p className="text-xs text-text-secondary">{row.processing}</p>}
          {row.last_error && <p className="text-xs text-amber-700 dark:text-amber-300">{row.last_error}</p>}
        </div>
        <div className="shrink-0 text-right text-xs text-text-secondary">{Math.ceil(row.file_size/1024)} KB<br/>{formatDateShort(row.received_at)}</div>
        <a className="font-semibold text-primary hover:underline" target="_blank" rel="noopener noreferrer"
          href={ENDPOINT+qs({orgId,view:'cv-preview',id:row.id,preview:true})}>{/\.pdf$/i.test(row.file_name)?'Preview':'Download'}</a>
      </li>)}</ul>
    </div>}
  </section>;
}
