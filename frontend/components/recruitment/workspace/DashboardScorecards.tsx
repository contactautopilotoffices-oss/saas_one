'use client';
import React,{useState} from 'react';
import type {RecruitmentDashboard} from '@/backend/lib/candidates/types';
import {api} from '@/frontend/components/candidates/api';
import {useUi,Spinner} from '@/frontend/components/candidates/ui';
import {BTN,INK3} from './hub-ui';

export default function DashboardScorecards({orgId,cards}:{orgId:string;cards:RecruitmentDashboard['today']['scorecardsPending']}){
  const [busy,setBusy]=useState<string|null>(null);
  const {notify}=useUi();
  const open=async(id:string)=>{
    setBusy(id);
    const result=await api<{url:string}>('/api/candidates/scorecards/open',{method:'POST',json:{orgId,scorecardId:id}});
    setBusy(null);
    if(result.ok)window.location.assign(result.data.url);else notify(result.error,'error');
  };
  return <div className="space-y-2">{cards.map((card,i)=><div key={card.id??`${card.interviewId}-${i}`} className="flex flex-wrap items-center gap-2 rounded-xl border border-border p-3">
    <div className="min-w-0 flex-1"><strong className="block text-sm">{card.candidateName}</strong><span className={`block text-xs ${INK3}`}>Assigned to {card.panelName??'Interviewer'}{card.round?` · ${card.round}`:''}</span></div>
    {card.id&&card.canOpen&&<button type="button" disabled={busy!==null} onClick={()=>void open(card.id!)} className={BTN} aria-label={`Open scorecard for ${card.candidateName}`}>{busy===card.id&&<Spinner/>}Open scorecard</button>}
  </div>)}</div>;
}
