'use client';
import React,{useEffect,useState} from 'react';
import type {IdentityReviewItem} from '@/backend/lib/candidates/identity-review';
import {api,qs} from './api';
import {BTN_PRIMARY,BTN_SECONDARY,Dialog,INPUT,Spinner,useUi} from './ui';

export default function IdentityReview({orgId,onChanged}:{orgId:string;onChanged:()=>void}) {
  const [open,setOpen]=useState(false),[page,setPage]=useState(1),[nonce,setNonce]=useState(0);
  const [data,setData]=useState<{reviews:IdentityReviewItem[];total:number}|null>(null),[error,setError]=useState('');
  const [selected,setSelected]=useState<IdentityReviewItem|null>(null),[target,setTarget]=useState(''),[email,setEmail]=useState(''),[phone,setPhone]=useState(''),[alternatePhone,setAlternatePhone]=useState('');
  const [confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false);
  const {notify}=useUi();
  useEffect(()=>{if(!open)return;const ctrl=new AbortController();void api<{reviews:IdentityReviewItem[];total:number}>(`/api/candidates/identity${qs({orgId,page})}`,{signal:ctrl.signal}).then(r=>{if(ctrl.signal.aborted)return;if(r.ok){setData(r.data);setError('');}else setError(r.error);});return()=>ctrl.abort();},[orgId,open,page,nonce]);
  const choose=(r:IdentityReviewItem)=>{setSelected(r);setTarget('');setEmail(String(r.payload.email??(r.payload._input as {email?:string})?.email??''));setPhone(String(r.payload.phone??(r.payload._input as {phone?:string})?.phone??''));setAlternatePhone(String(r.payload.alternate_phone??(r.payload._input as {alternatePhone?:string})?.alternatePhone??''));setConfirmed(false);setError('');};
  const decide=async(decision:'attach'|'correct'|'merge')=>{
    if(!selected)return;setBusy(true);setError('');
    const r=await api<{reviewOpen?:boolean;resumeNotice?:string}>('/api/candidates/identity',{method:'PATCH',json:{orgId,reviewId:selected.id,decision,targetId:target==='new'?null:target,email,phone,alternatePhone,confirm:confirmed||undefined}});
    setBusy(false);if(!r.ok){setError(r.error);return;}
    notify(r.data.resumeNotice??(r.data.reviewOpen?'Contacts saved; other conflicting profiles still need review.':'Identity review saved'),'success');
    setSelected(null);setData(null);setNonce(n=>n+1);onChanged();
  };
  return <>
    <button type="button" className={BTN_SECONDARY} onClick={()=>{setData(null);setOpen(true);}}>Duplicate review</button>
    <Dialog open={open} onClose={()=>{if(!busy){setOpen(false);setSelected(null);}}} title="Candidate duplicate review" labelId="candidate-identity-review" size="lg">
      <p className="mb-4 text-sm text-text-secondary">Review conflicting identities here. Existing candidates remain searchable. All source details and history are retained.</p>
      {error&&<p role="alert" className="mb-3 text-sm text-error">{error}</p>}
      {!selected?<>
        {!data&&!error?<Spinner/>:data?.reviews.length===0?<p>No unclear matches to review.</p>:data?.reviews.map(r=><button key={r.id} type="button" className="mb-2 block w-full rounded-xl border border-border bg-surface px-4 py-3 text-left" onClick={()=>choose(r)}><strong className="block">{r.reason}</strong><span className="text-sm text-text-secondary">{r.source==='existing'?'Existing profiles':r.source} · {r.candidates.map(p=>p.full_name).join(', ')}</span></button>)}
        {data&&data.total>25&&<div className="mt-3 flex items-center justify-between"><button className={BTN_SECONDARY} disabled={page===1} onClick={()=>{setData(null);setPage(p=>p-1);}}>Previous</button><span>Page {page} of {Math.ceil(data.total/25)}</span><button className={BTN_SECONDARY} disabled={page*25>=data.total} onClick={()=>{setData(null);setPage(p=>p+1);}}>Next</button></div>}
      </>:<div className="space-y-4">
        <button type="button" className={BTN_SECONDARY} disabled={busy} onClick={()=>setSelected(null)}>Back to review list</button>
        <p className="font-semibold">{selected.reason}</p>
        {selected.source!=='existing'&&<section aria-label="Incoming candidate details" className="rounded-xl bg-surface-elevated p-3 text-sm"><strong className="block">Incoming: {String(selected.payload.full_name??(selected.payload._input as {fullName?:string})?.fullName??'Resume details')}</strong><span>{String(selected.payload.email??(selected.payload._input as {email?:string})?.email??'No email')} · {String(selected.payload.phone??(selected.payload._input as {phone?:string})?.phone??'No phone')}</span></section>}
        <fieldset disabled={busy} className="space-y-2"><legend className="mb-2 text-sm font-semibold">Choose the profile to keep or correct</legend>
          {selected.candidates.map(c=><label key={c.id} className="flex items-start gap-3 rounded-xl border border-border p-3"><input type="radio" name="identity-target" value={c.id} checked={target===c.id} onChange={()=>{setTarget(c.id);setConfirmed(false);if(selected.source==='existing'){setEmail(c.email??'');setPhone(c.phone??'');setAlternatePhone(c.alternate_phone??'');}}}/><span><strong className="block">{c.full_name}</strong><span className="block text-sm">{c.email||'No email'} · {c.phone||'No phone'}</span>{c.date_of_birth&&<span className="text-xs text-text-secondary">Date of birth: {c.date_of_birth}</span>}</span></label>)}
          {selected.source!=='existing'&&<label className="flex items-center gap-3 rounded-xl border border-border p-3"><input type="radio" name="identity-target" checked={target==='new'} onChange={()=>{setTarget('new');setConfirmed(false);}}/>Create a separate profile using corrected, unique contacts</label>}
        </fieldset>
        <div className="grid gap-3 sm:grid-cols-2"><label className="text-sm">Correct email<input aria-label="Correct email" className={`${INPUT} mt-1`} type="email" value={email} disabled={busy} onChange={e=>setEmail(e.target.value)}/></label><label className="text-sm">Correct phone<input aria-label="Correct phone" className={`${INPUT} mt-1`} type="tel" value={phone} disabled={busy} onChange={e=>setPhone(e.target.value)}/></label></div>
        <label className="block text-sm">Correct alternate phone<input aria-label="Correct alternate phone" className={`${INPUT} mt-1`} type="tel" value={alternatePhone} disabled={busy} onChange={e=>setAlternatePhone(e.target.value)}/></label>
        <button type="button" className={BTN_PRIMARY} disabled={busy||!target} onClick={()=>void decide(selected.source==='existing'?'correct':'attach')}>{busy&&<Spinner/>}{selected.source==='existing'?'Save corrected contacts':'Attach incoming details'}</button>
        {selected.candidates.length>1&&<div className="space-y-3 border-t border-border pt-4"><label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={confirmed} disabled={busy} onChange={e=>setConfirmed(e.target.checked)}/>I have compared all these profiles and confirm they belong to the same person. Keep the selected profile and preserve their linked records and history.</label><button type="button" className={BTN_SECONDARY} disabled={busy||!confirmed||!target||target==='new'} onClick={()=>void decide('merge')}>Merge confirmed duplicate profiles</button></div>}
      </div>}
    </Dialog>
  </>;
}
