'use client';

import { useEffect, useState } from 'react';
import { ArrowDown, ArrowUp, Plus, Settings2, X } from 'lucide-react';
import { defaultWorkflow, eligibleDestination, fixedStep, localKey, outcomes, activityKinds, ruleSummary, stepFor, workflowIssue,
  type Template, type Workflow, type WorkflowBoard, type Step, type Results, type Outcome } from '@/backend/lib/candidates/pipeline-workflow';
import type { StageDef } from '@/backend/lib/candidates/stage-list';
import type { PositionMember } from '@/backend/lib/candidates/types';
import { api, qs } from './api';
import { BTN_GHOST, BTN_PRIMARY, BTN_SECONDARY, CARD, Dialog, INPUT, LABEL, WELL, useUi } from './ui';

const path='/api/candidates/pipeline-workflows';
export function useWorkflowBoard(orgId:string,positionId:string|undefined,nonce:number,version:number){
  const [state,setState]=useState<{key:string;data?:WorkflowBoard;error?:string}>();
  const key=orgId+'/'+positionId;
  useEffect(()=>{
    if(!positionId)return;
    const ctrl=new AbortController();
    void api<WorkflowBoard>(path+qs({orgId,positionId}),{signal:ctrl.signal}).then(res=>{
      if(!ctrl.signal.aborted)setState(current=>res.ok?{key,data:res.data}:{key,data:current?.key===key?current.data:undefined,error:res.error});
    });
    return ()=>ctrl.abort();
  },[key,orgId,positionId,nonce,version]);
  return state?.key===key?state:undefined;
}
type Context={orgId:string;positionId:string};
function post<T>(ctx:Context,body:Record<string,unknown>){return api<T>(path,{json:{...ctx,...body}});}

export function WorkflowControls({ctx,positionName,stages,data,error,members,disabled,configure,onConfigured,refresh}:{
  ctx:Context;positionName:string;stages:StageDef[];data?:WorkflowBoard;error?:string;members:PositionMember[]|null;disabled:boolean;
  configure:boolean;onConfigured:()=>void;refresh:()=>void;
}){
  const {notify}=useUi();
  const [manage,setManage]=useState(false);
  const [editor,setEditor]=useState<{base:Template|null;steps:Workflow;name:string}|null>(null);
  const [target,setTarget]=useState<{template:Template|null}|null>(null);
  const [moves,setMoves]=useState<Record<string,string>>({});
  const [saving,setSaving]=useState(false);
  const [feedback,setFeedback]=useState('');
  useEffect(()=>{if(configure){setManage(true);onConfigured();}},[configure,onConfigured]);
  const templates=data?.templates??[],applied=data?.applied;
  const choices=applied&&!templates.some(t=>t.id===applied.id)?[applied,...templates]:templates;
  const baseline=defaultWorkflow(stages);
  const select=(t:Template|null)=>{setMoves({});setFeedback('');setTarget({template:t});setManage(false);};
  const edit=(t:Template|null,duplicate=false)=>{setEditor({base:duplicate?null:t,steps:structuredClone(t?.steps??baseline),name:duplicate?(t?.name??'Workflow')+' copy':t?.name??''});setManage(false);};
  const next=target?.template?.steps??baseline;
  const affected=(members??[]).filter(m=>!stepFor(next,m.stage));
  async function apply(){
    if(!target||!members)return;
    setSaving(true);
    const res=await post(ctx,{action:'apply',expected:applied?.id??null,template:target.template?.id??null,
      moves:Object.fromEntries(affected.map(m=>[m.id,{from:m.stage,to:moves[m.id]}]))});
    setSaving(false);
    if(!res.ok){setFeedback(res.error);refresh();return}
    setTarget(null);notify('Position workflow updated.','success');refresh();
  }
  const selection=<label className="flex flex-wrap items-center gap-2 text-sm text-text-secondary">Workflow
    <select className={INPUT+' w-auto max-w-full'} aria-label="Position workflow" value={applied?.id??''} disabled={!!error||!data?.canEdit||disabled||!members||saving}
      onChange={e=>select(choices.find(t=>t.id===e.target.value)??null)}>
      <option value="">{data?'Organization default':error?'Workflow unavailable':'Loading workflow…'}</option>{choices.map(t=><option key={t.id} value={t.id}>{t.name} · v{t.revision}</option>)}
    </select></label>;
  return <><div className="flex flex-wrap items-center gap-2">{selection}
    <button className={BTN_SECONDARY} onClick={()=>setManage(true)} ><Settings2 className="size-4"/>Configure workflow</button></div>
    <Dialog open={manage} onClose={()=>setManage(false)} labelId="workflow-manage" title="Position workflows" description={positionName} size="md">
      {error?<p role="alert">{error} <button className={BTN_GHOST} onClick={refresh}>Retry</button></p>:!data?<p role="status">Loading workflows…</p>:<div className="space-y-3">
        {selection}<div className={WELL+' p-3'}><strong>{applied?.name??'Organization default'}</strong><p className="text-sm text-text-secondary">{(applied?.steps??baseline).filter(s=>s.id!=='out').map(s=>s.name).join(' → ')}</p></div>
        {data.canEdit&&!disabled&&<><button className={BTN_PRIMARY} disabled={!baseline.length} onClick={()=>edit(null)}><Plus className="size-4"/>Create workflow</button>
        {templates.map(t=><div key={t.id} className={CARD+' flex flex-wrap items-center gap-2 p-3'}><strong className="mr-auto">{t.name} · v{t.revision}</strong><button className={BTN_GHOST} onClick={()=>edit(t)}>Edit</button><button className={BTN_GHOST} onClick={()=>edit(t,true)}>Copy</button>{applied?.id!==t.id&&<button className={BTN_SECONDARY} onClick={()=>select(t)}>Use workflow</button>}</div>)}</>}
      </div>}
    </Dialog>
    {editor&&<WorkflowEditor ctx={ctx} base={editor.base} initial={editor.steps} initialName={editor.name} stages={stages} onClose={()=>{setEditor(null);setManage(true)}} onSaved={t=>{setEditor(null);refresh();select(t)}}/>}
    {target&&<Dialog open labelId="workflow-apply" onClose={()=>{if(!saving)setTarget(null)}} title={'Apply '+(target.template?.name??'organization default')+'?'} description={positionName+' · Existing activity history is kept.'} footer={<><button className={BTN_GHOST} disabled={saving} onClick={()=>setTarget(null)}>Cancel</button><button className={BTN_PRIMARY} disabled={saving||!members||affected.some(m=>!moves[m.id])} onClick={()=>void apply()}>Apply workflow</button></>}>
      <div className="space-y-3"><p className={WELL+' p-3'}>{next.filter(s=>s.id!=='out').map(s=>s.name).join(' → ')}</p>
      {affected.length>0&&<h3 className="font-semibold">Choose a destination for {affected.length} affected candidate{affected.length===1?'':'s'}</h3>}
      {affected.map(m=><label key={m.id} className={LABEL}>{m.record?.fullName??'Candidate'} · {stepFor(applied?.steps??baseline,m.stage)?.statuses.find(s=>s.key===m.stage)?.name??m.stage}
        <select className={INPUT} value={moves[m.id]??''} onChange={e=>setMoves({...moves,[m.id]:e.target.value})}><option value="">Choose a destination</option>{next.map(s=><optgroup key={s.id} label={s.name}>{s.statuses.filter(t=>eligibleDestination(s,t.key)).map(t=><option key={t.key} value={t.key}>{t.name}</option>)}</optgroup>)}</select></label>)}
      {feedback&&<p role="alert" className="text-error">{feedback}</p>}</div>
    </Dialog>}</>;
}

function WorkflowEditor({ctx,base,initial,initialName,stages,onClose,onSaved}:{ctx:Context;base:Template|null;initial:Workflow;initialName:string;stages:StageDef[];onClose:()=>void;onSaved:(t:Template)=>void}){
  const [steps,setSteps]=useState(initial),[name,setName]=useState(initialName),[selected,setSelected]=useState(initial.find(s=>s.id==='l2_pending')?.id??initial[0]?.id);
  const [saving,setSaving]=useState(false),[error,setError]=useState('');
  const [adding,setAdding]=useState(false),[newStage,setNewStage]=useState('');
  const [trial,setTrial]=useState<Results>({});
  const step=steps.find(s=>s.id===selected)??steps[0],idx=steps.indexOf(step),library=defaultWorkflow(stages);
  const suggestions: Step['activities'][number][] = [...new Map([...steps.flatMap(s=>s.activities),...[
    ['L2 interview','Interview'],['Assignment','Assignment'],['Portfolio review','Review'],['Reference check','Custom check'],
  ].map(([name,type])=>({id:name,name,type:type as Step['activities'][number]['type']}))].filter(a=>a.name).map(a=>[a.name,a])).values()];
  const protectedStep=fixedStep(step),side=step.id==='out';
  const patch=(changes:Partial<Step>)=>setSteps(steps.map(s=>s===step?{...s,...changes}:s));
  const shift=(n:number)=>{const list=[...steps];[list[idx+n],list[idx]]=[list[idx],list[idx+n]];setSteps(list)};
  const canShift=(n:number)=>!!steps[idx+n]&&!fixedStep(steps[idx+n])&&steps[idx+n].id!=='out';
  function insert(s:Step){
    const salary=steps.findIndex(g=>g.statuses.some(t=>t.key==='salary_pending'));
    const sideIndex=steps.findIndex(g=>g.id==='out');
    const end=salary>=0?salary:sideIndex>=0?sideIndex:steps.length;
    const at=s.id==='out'?steps.length:Math.max(1,Math.min(idx+1,end));
    setSteps([...steps.slice(0,at),s,...steps.slice(at)]);setSelected(s.id);setAdding(false);setNewStage('');
  }
  async function save(){
    const issue=workflowIssue(steps,stages);
    if(steps.some(s=>!s.name.trim()||s.activities.some(a=>!a.name.trim())||s.statuses.some(t=>!t.name.trim()))){setError('Give each stage, status and activity a name.');return}
    if(!name.trim()||issue){setError(issue??'Name this workflow first.');return}
    setSaving(true);setError('');
    const res=await post<{template:Template}>(ctx,{action:'save',base:base?.id??null,name:name.trim(),steps});
    setSaving(false);if(!res.ok){setError(res.error);return}onSaved(res.data.template);
  }
  return <Dialog open size="xl" labelId="workflow-editor" title={base?'Edit workflow':'Create workflow'} description={base?'Saving a revision leaves other positions on their current version.':'Build a reusable pipeline from your organization’s stages.'} onClose={()=>{if(!saving)onClose()}}
    footer={<><button className={BTN_GHOST} disabled={saving} onClick={onClose}>Cancel</button><button className={BTN_PRIMARY} disabled={saving} onClick={()=>void save()}>Save workflow</button></>}>
    <label className={LABEL}>Workflow name<input className={INPUT} value={name} maxLength={80} disabled={!!base} onChange={e=>setName(e.target.value)} placeholder="e.g. Intern hiring"/></label>
    <div className="mt-4 grid gap-4 md:grid-cols-[minmax(170px,0.8fr)_minmax(0,1.8fr)]">
      <section><div className="mb-2 flex items-center justify-between"><h3 className="font-semibold">Stages</h3><button className={BTN_GHOST} onClick={()=>setAdding(!adding)}><Plus className="size-4"/>Add stage</button></div>
      {adding&&<div className={WELL+' mb-2 space-y-2 p-3'}><label className={LABEL}>Stage library<select className={INPUT} value="" onChange={e=>{const s=library.find(g=>g.id===e.target.value);if(s)insert(s)}}><option value="">Restore a stage</option>{library.filter(g=>!steps.some(s=>s.id===g.id)).map(g=><option key={g.id} value={g.id}>{g.name}</option>)}</select></label>
        <label className={LABEL}>Custom stage name<input className={INPUT} value={newStage} maxLength={80} onChange={e=>setNewStage(e.target.value)}/></label><button disabled={!newStage.trim()} className={BTN_SECONDARY} onClick={()=>insert({id:localKey(),name:newStage.trim(),statuses:[{key:localKey(),name:'Pending',kind:'active'}],activities:[],rule:'all'})}>Add custom stage</button></div>}
      <div className="flex gap-1 overflow-x-auto md:flex-col">{steps.map(s=><button key={s.id} aria-pressed={s===step} className={'shrink-0 rounded-lg px-3 py-2 text-left text-sm '+(s===step?'bg-primary/10 font-semibold text-primary-dark':'hover:bg-muted')} onClick={()=>setSelected(s.id)}>{s.name}</button>)}</div></section>
      <section className={CARD+' space-y-4 p-4'}><div className="flex flex-wrap items-center gap-2"><strong className="mr-auto">{step.name}</strong>
      {!side&&!protectedStep&&<><button aria-label="Move stage earlier" className={BTN_GHOST} disabled={!canShift(-1)} onClick={()=>shift(-1)}><ArrowUp className="size-4"/></button><button aria-label="Move stage later" className={BTN_GHOST} disabled={!canShift(1)} onClick={()=>shift(1)}><ArrowDown className="size-4"/></button><button className={BTN_GHOST} onClick={()=>{setSteps(steps.filter(s=>s!==step));setSelected(steps[idx-1]?.id??steps[idx+1].id)}}>Remove stage</button></>}
      </div>
      {!side&&!protectedStep&&<label className={LABEL}>Stage name<input className={INPUT} value={step.name} maxLength={80} onChange={e=>patch({name:e.target.value})}/></label>}
      <details><summary className="cursor-pointer font-semibold">Board statuses ({step.statuses.length})</summary><div className="mt-2 space-y-2">{step.statuses.map((s,i)=><div key={s.key} className="flex items-center gap-1">
        <input aria-label={'Status name '+(i+1)} className={INPUT} value={s.name} disabled={protectedStep} maxLength={80} onChange={e=>patch({statuses:step.statuses.map((t,j)=>j===i?{...t,name:e.target.value}:t)})}/>
        <select aria-label={'Status kind '+(i+1)} className={INPUT+' max-w-32'} disabled={protectedStep||!s.key.startsWith('wf_')||side} value={s.kind} onChange={e=>patch({statuses:step.statuses.map((t,j)=>j===i?{...t,kind:e.target.value as typeof s.kind}:t)})}>{(side?['out']:['active','selected','rejected','neutral']).map(k=><option key={k}>{k}</option>)}</select>
        {!protectedStep&&<button className={BTN_GHOST} aria-label={'Remove status '+s.name} disabled={step.statuses.length===1} onClick={()=>patch({statuses:step.statuses.filter(t=>t!==s)})}><X className="size-4"/></button>}</div>)}
        {!protectedStep&&<button className={BTN_SECONDARY} onClick={()=>patch({statuses:[...step.statuses,{key:localKey(),name:'New status',kind:side?'out':'active'}]})}>Add status</button>}</div></details>
      {!side&&<><div className="flex flex-wrap items-center justify-between gap-2"><h3 className="font-semibold">Activities</h3><button className={BTN_SECONDARY} onClick={()=>patch({activities:[...step.activities,{id:crypto.randomUUID(),name:'',type:'Interview'}]})}><Plus className="size-4"/>Add activity</button></div>
      <datalist id="pipeline-activity-library">{suggestions.map(a=><option key={a.name} value={a.name}/>)}</datalist>
      {step.activities.map((a,i)=><div key={a.id} className={WELL+' space-y-2 p-3'}><label className={LABEL}>Activity name<input className={INPUT} value={a.name} list="pipeline-activity-library" placeholder="Choose an activity or type a name" maxLength={60} onChange={e=>{const name=e.target.value;const suggestion=suggestions.find(v=>v.name===name);patch({activities:step.activities.map((t,j)=>i===j?{...t,name,type:suggestion?.type??t.type}:t)})}}/></label>
        <div className="flex flex-wrap items-center gap-1"><select aria-label={'Activity type '+(i+1)} className={INPUT+' w-auto'} value={a.type} onChange={e=>patch({activities:step.activities.map((t,j)=>i===j?{...t,type:e.target.value as typeof a.type}:t)})}>{activityKinds.map(k=><option key={k}>{k}</option>)}</select>
        {[-1,1].map(delta=><button key={delta} aria-label={delta<0?'Move activity earlier':'Move activity later'} className={BTN_GHOST} disabled={!step.activities[i+delta]} onClick={()=>{const acts=[...step.activities];[acts[i],acts[i+delta]]=[acts[i+delta],acts[i]];patch({activities:acts})}}>{delta<0?'↑':'↓'}</button>)}
        <button className={BTN_GHOST} onClick={()=>patch({activities:step.activities.filter(t=>t!==a)})}>Remove</button></div></div>)}
      {step.activities.length>0&&<><fieldset className={WELL+' p-3'}><legend className="text-sm font-semibold">Complete this stage when candidates</legend>{(['any','all'] as const).map(rule=><label key={rule} className="mr-4 inline-flex items-center gap-1"><input type="radio" name="workflow-rule" checked={step.rule===rule} onChange={()=>patch({rule})}/>{rule==='any'?'Pass any one activity':'Pass all activities'}</label>)}</fieldset>
      <details><summary className="cursor-pointer font-semibold">Test this rule</summary>{step.activities.map(a=><label key={a.id} className={LABEL}>{a.name||'Activity'}<select className={INPUT} value={trial[a.id]??'Pending'} onChange={e=>setTrial({...trial,[a.id]:e.target.value as Outcome})}>{outcomes.filter(v=>v!=='Submitted'||a.type==='Assignment').map(v=><option key={v}>{v}</option>)}</select></label>)}<p role="status" className="mt-2 text-sm">{ruleSummary(step,trial).text}</p></details></>}
      {protectedStep&&<p className="text-xs text-text-secondary">Existing approval, salary and offer requirements still apply.</p>}</>}
      </section></div>{error&&<p role="alert" className="mt-3 text-error">{error}</p>}
  </Dialog>;
}

export function ActivityReview({ctx,template,member,results,canEdit,onClose,onChanged}:{ctx:Context;template:Template;member:PositionMember;results:Results;canEdit:boolean;onClose:()=>void;onChanged:()=>void}){
  const step=stepFor(template.steps,member.stage);
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[values,setValues]=useState(results);
  useEffect(()=>setValues(results),[results]);
  if(!step)return null;
  async function review(activity:string,result:Outcome){
    setBusy(true);setError('');
    const res=await post(ctx,{action:'review',member:member.id,template:template.id,stage:member.stage,activity,expected:values[activity]??'Pending',result});
    setBusy(false);if(!res.ok){setError(res.error);onChanged();return}
    setValues(v=>({...v,[activity]:result}));onChanged();
  }
  return <Dialog open onClose={()=>{if(!busy)onClose()}} labelId="workflow-activities" title={member.record?.fullName??'Candidate activities'} description={step.name+' · '+(step.rule==='any'?'Pass any one activity':'Pass all activities')}>
    <div className="space-y-3">{step.activities.map(a=><label key={a.id} className={LABEL}>{a.name} · {a.type}<select className={INPUT} disabled={!canEdit||busy} value={values[a.id]??'Pending'} onChange={e=>void review(a.id,e.target.value as Outcome)}>{outcomes.filter(o=>o!=='Submitted'||a.type==='Assignment').map(o=><option key={o}>{o}</option>)}</select></label>)}
    <p className={WELL+' p-3'} role="status">{ruleSummary(step,values).done?'Stage complete · ':''}{ruleSummary(step,values).text}</p>{error&&<p role="alert" className="text-error">{error}</p>}</div>
  </Dialog>;
}
