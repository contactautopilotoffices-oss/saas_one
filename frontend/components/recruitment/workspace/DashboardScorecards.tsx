'use client';
import { X, Undo2 } from 'lucide-react';
import React,{useState} from 'react';
import type {RecruitmentDashboard} from '@/backend/lib/candidates/types';
import {api} from '@/frontend/components/candidates/api';
import {useUi,Spinner} from '@/frontend/components/candidates/ui';
import {BTN,H2,INK3} from './hub-ui';

type Work=RecruitmentDashboard['today'];
export type OnDismiss = (id:string,dismissed:boolean)=>void;
export default function DashboardScorecards({orgId,work,onDismiss,interviews=false}:{orgId:string;work:Work;onDismiss:OnDismiss;interviews?:boolean}){
  const [showHidden,setShowHidden]=useState(false);
  const hidden=work.scorecardsDismissed??[];
  const restoring=showHidden&&hidden.length>0;
  const cards=restoring?hidden:work.scorecardsPending;
  const [busy,setBusy]=useState<string|null>(null);
  const {notify}=useUi();
  const open=async(id:string)=>{
    setBusy(id);
    const result=await api<{url:string}>('/api/candidates/scorecards/open',{method:'POST',json:{orgId,scorecardId:id}});
    setBusy(null);
    if(result.ok)window.location.assign(result.data.url);else notify(result.error,'error');
  };
  async function change(id:string){
    setBusy(id);
    const result=await api('/api/candidates/dashboard',{method:'PATCH',json:{orgId,scorecardId:id,dismissed:!restoring}});
    setBusy(null);
    if(!result.ok){notify(result.error,'error');return}
    onDismiss(id,!restoring);
    if(restoring&&hidden.length===1)setShowHidden(false);
  }
  return <>
    <div className="flex flex-wrap items-center justify-between gap-2">
      {interviews&&<h2 className={H2}>{restoring?'Dismissed scorecards':'Scorecards overdue'}</h2>}
      {hidden.length>0&&<button type="button" aria-pressed={restoring} disabled={!!busy} onClick={()=>setShowHidden(!restoring)} className="py-1 text-xs font-semibold text-primary-dark hover:underline dark:text-primary">
        {restoring?'Show pending':'Show dismissed ('+hidden.length+')'}
      </button>}
    </div>
    {interviews&&!cards.length&&<p className={`mt-2 text-sm ${INK3}`}>{hidden.length?'No overdue scorecards to show.':'Every scorecard is in.'}</p>}
    {cards.length>0&&<div role={interviews?'group':undefined} aria-label={interviews?'Scorecard list':undefined} tabIndex={interviews?0:undefined} className={interviews?'mt-2 max-h-[min(22rem,55dvh)] space-y-2 overflow-y-auto rounded-xl pr-1 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary':'space-y-2'}>
    {cards.map((card,i)=><div key={card.id??`${card.interviewId}-${i}`} className="flex flex-wrap items-center gap-2 rounded-xl border border-border p-3">
      <div className="min-w-0 flex-[1_1_8rem] break-words"><strong className="block text-sm">{card.candidateName}</strong><span className={`block text-xs ${INK3}`}>Assigned to {card.panelName??'Interviewer'}{card.round?` · ${card.round}`:''}</span></div>
      {card.id&&card.canOpen&&<div className="flex items-center gap-1">
        {!restoring&&<button type="button" disabled={!!busy} onClick={()=>void open(card.id!)} className={BTN+' !px-3'} aria-label={`Open scorecard for ${card.candidateName}`}>Open scorecard</button>}
        <button type="button" disabled={!!busy} onClick={()=>void change(card.id!)} title={restoring?'Restore to dashboard':'Dismiss from my dashboard'} aria-label={`${restoring?'Restore':'Dismiss'} scorecard for ${card.candidateName}`} className={restoring?BTN:'grid size-9 place-items-center rounded-full text-text-secondary hover:bg-muted hover:text-text-primary'}>
        {busy===card.id?<Spinner/>:restoring?<Undo2 size={15}/>:<X size={16}/>}{restoring&&'Restore'}</button>
      </div>}
    </div>)}
    </div>}
  </>;
}
