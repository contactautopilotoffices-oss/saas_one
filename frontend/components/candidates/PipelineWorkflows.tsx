'use client';

import { useEffect, useState } from 'react';
import { Eye, Plus, Settings2, Undo2, X } from 'lucide-react';
import { WorkflowCanvas } from './WorkflowCanvas';
import { canConnect, initialRoutes, stageCell, defaultWorkflow, eligibleDestination, fixedStep, localKey, outcomes, activityKinds, ruleSummary, stepFor, workflowIssue, workflowStages,
  type Template, type Workflow, type WorkflowBoard, type Step, type Results, type Outcome } from '@/backend/lib/candidates/pipeline-workflow';
import { nextChoices, type StageDef } from '@/backend/lib/candidates/stage-list';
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

export function WorkflowControls({ctx,positionName,stages,data,error,members,closed,busy,configure,onConfigured,refresh}:{
  ctx:Context;positionName:string;stages:StageDef[];data?:WorkflowBoard;error?:string;members:PositionMember[]|null;closed:boolean;busy:boolean;
  configure:boolean;onConfigured:()=>void;refresh:()=>void;
}){
  const {notify}=useUi();
  const disabled=closed||busy;
  const [creation,setCreation]=useState<{name:string;source:'standard'|'copy'}|null>(null);
  const [manage,setManage]=useState(false);
  const [editor,setEditor]=useState<{base:Template|null;steps:Workflow;name:string;expected:string|null}|null>(null);
  const [target,setTarget]=useState<{template:Template|null;expected:string|null}|null>(null);
  const [moves,setMoves]=useState<Record<string,string>>({});
  const [saving,setSaving]=useState(false);
  const [feedback,setFeedback]=useState('');

  const templates=data?.templates??[],applied=data?.applied;
  const choices=applied&&!templates.some(t=>t.id===applied.id)?[applied,...templates]:templates;
  const baseline=defaultWorkflow(stages);
  const newName=creation?.name.trim()??'';
  const nameInUse=templates.some(t=>t.name.toLowerCase()===newName.toLowerCase());
  function newWorkflow(){
    setManage(false);
    setCreation({name:'',source:'standard'});
  }
  const select=(t:Template|null,expected=applied?.id??null)=>{setMoves({});setFeedback('');setTarget({template:t,expected});setManage(false);};
  const edit=(t:Template|null,duplicate=false)=>{setEditor({expected:applied?.id??null,base:duplicate?null:t,steps:structuredClone(t?.steps??baseline),name:duplicate?(t?.name??'Workflow')+' copy':t?.name??''});setManage(false);};
  function configurePosition(){
    if (data?.canEdit && !disabled) {
      edit(applied ?? null);
      if (!applied) {
        const name=(positionName+' hiring').slice(0,80);
        const exists=templates.some(t=>t.name.toLowerCase()===name.toLowerCase());
        setEditor(current => current && {...current,name:exists ? name.slice(0,69)+' · '+ctx.positionId.slice(0,8) : name});
      }
    } else setManage(true);
  }
  useEffect(()=>{
    if(configure && (data || error)){configurePosition();onConfigured();}
  },[configure,data,error]);
  const next=target?.template?.steps??baseline;
  const affected=(members??[]).filter(m=>!stepFor(next,m.stage));
  async function apply(){
    if(!target||!members)return;
    setSaving(true);
    const res=await post(ctx,{action:'apply',expected:target.expected,template:target.template?.id??null,
      moves:Object.fromEntries(affected.map(m=>[m.id,{from:m.stage,to:moves[m.id]}]))});
    setSaving(false);
    if(!res.ok){setFeedback(res.error);refresh();return}
    setTarget(null);notify('Position workflow updated.','success');refresh();
  }
  async function savedForPosition(t:Template){
    const expected=editor!.expected;
    setEditor(null);
    if(closed){notify('Workflow saved to the library.','success');refresh();return;}
    if(!members || members.some(m=>!stepFor(t.steps,m.stage))){select(t,expected);return;}
    setSaving(true);
    const res=await post(ctx,{action:'apply',template:t.id,expected,moves:{}});
    setSaving(false);
    if(res.ok)notify('Position workflow updated.','success');
    else {select(t,expected);setFeedback(res.error);}
    refresh();
  }
  const selection=<label className="grid gap-1 text-sm text-text-secondary">Workflow
    <select className={INPUT+' w-auto max-w-full'} aria-label="Position workflow" value={applied?.id??''} disabled={!!error||!data?.canEdit||disabled||!members||saving}
      onChange={e=>select(choices.find(t=>t.id===e.target.value)??null)}>
      <option value="">{data?'Organization default':error?'Workflow unavailable':'Loading workflow…'}</option>{choices.map(t=><option key={t.id} value={t.id}>{t.name} · v{t.revision}</option>)}
    </select></label>;
  return <><div className="flex flex-wrap items-end gap-2">{selection}
    {data?.canEdit && <button className={BTN_SECONDARY} disabled={busy||saving||!!error} onClick={newWorkflow}><Plus className="size-4"/>New workflow</button>}
    <button className={BTN_SECONDARY} disabled={saving || !data && !error} onClick={configurePosition}><Settings2 className="size-4"/>Configure</button></div>
    {creation && <Dialog open title="New workflow" labelId="new-workflow-title" onClose={()=>setCreation(null)}>
      <form className="grid gap-4" onSubmit={e=>{
        e.preventDefault();
        if(!newName || nameInUse)return;
        setEditor({name:newName,base:null,expected:applied?.id??null,steps:structuredClone(creation.source==='copy' && applied ? applied.steps : baseline)});
        setCreation(null);
      }}>
        <label className={LABEL}>Workflow name<input autoFocus required className={INPUT} maxLength={80} value={creation.name} onChange={e=>setCreation({...creation,name:e.target.value})}/></label>
        {nameInUse && <p role="alert">A workflow already uses this name.</p>}
        <fieldset className="grid gap-2"><legend className={LABEL}>Start from</legend>
          <label><input type="radio" name="workflow-source" checked={creation.source==='standard'} onChange={()=>setCreation({...creation,source:'standard'})}/> Standard stages</label>
          <label><input type="radio" name="workflow-source" checked={creation.source==='copy'} onChange={()=>setCreation({...creation,source:'copy'})}/> Copy current workflow · {applied?.name??'Organization default'}</label>
        </fieldset>
        <button className={BTN_PRIMARY} disabled={!newName || nameInUse}>Open canvas</button>
      </form></Dialog>}
    <Dialog open={manage} onClose={()=>setManage(false)} labelId="workflow-manage" title="Position workflows" description={positionName} size="md">
      {error?<p role="alert">{error} <button className={BTN_GHOST} onClick={refresh}>Retry</button></p>:!data?<p role="status">Loading workflows…</p>:<div className="space-y-3">
        {selection}<WorkflowCanvas steps={applied?.steps??baseline}/>
        {data.canEdit&&!disabled&&<><button className={BTN_PRIMARY} disabled={!baseline.length} onClick={newWorkflow}><Plus className="size-4"/>Create workflow</button>
        {templates.map(t=><div key={t.id} className={CARD+' flex flex-wrap items-center gap-2 p-3'}><strong className="mr-auto">{t.name} · v{t.revision}</strong><button className={BTN_GHOST} onClick={()=>edit(t)}>Edit</button><button className={BTN_GHOST} onClick={()=>edit(t,true)}>Copy</button>{applied?.id!==t.id&&<button className={BTN_SECONDARY} onClick={()=>select(t)}>Use workflow</button>}</div>)}</>}
      </div>}
    </Dialog>
    {editor&&<WorkflowEditor libraryOnly={closed} ctx={ctx} base={editor.base} initial={editor.steps} initialName={editor.name} stages={stages} onClose={()=>setEditor(null)} onSaved={savedForPosition} onLibrary={()=>{setEditor(null);setManage(true)}}/>}
    {target&&<Dialog open labelId="workflow-apply" onClose={()=>{if(!saving)setTarget(null)}} title={'Apply '+(target.template?.name??'organization default')+'?'} description={positionName+' · Existing activity history is kept.'} footer={<><button className={BTN_GHOST} disabled={saving} onClick={()=>setTarget(null)}>Cancel</button><button className={BTN_PRIMARY} disabled={saving||!members||affected.some(m=>!moves[m.id])} onClick={()=>void apply()}>Apply workflow</button></>}>
      <div className="space-y-3"><WorkflowCanvas steps={next}/>
      {affected.length>0&&<h3 className="font-semibold">Choose a destination for {affected.length} affected candidate{affected.length===1?'':'s'}</h3>}
      {affected.map(m=><label key={m.id} className={LABEL}>{m.record?.fullName??'Candidate'} · {stepFor(applied?.steps??baseline,m.stage)?.statuses.find(s=>s.key===m.stage)?.name??m.stage}
        <select className={INPUT} value={moves[m.id]??''} onChange={e=>setMoves({...moves,[m.id]:e.target.value})}><option value="">Choose a destination</option>{next.map(s=><optgroup key={s.id} label={s.name}>{s.statuses.filter(t=>eligibleDestination(s,t.key)).map(t=><option key={t.key} value={t.key}>{t.name}</option>)}</optgroup>)}</select></label>)}
      {feedback&&<p role="alert" className="text-error">{feedback}</p>}</div>
    </Dialog>}</>;
}

function WorkflowEditor({libraryOnly,ctx,base,initial,initialName,stages,onClose,onSaved,onLibrary}:{libraryOnly:boolean;ctx:Context;base:Template|null;initial:Workflow;initialName:string;stages:StageDef[];onClose:()=>void;onSaved:(t:Template)=>void;onLibrary:()=>void}){
  const [steps,replaceSteps]=useState<Workflow>(()=>initial.map((s,i)=>({...s,cell:stageCell(initial,i),
    ...(initial.some(to=>canConnect(initial,s,to)) ? {next:s.next??initialRoutes(initial,s).filter(id=>initial.some(to=>to.id===id && canConnect(initial,s,to)))} : {})}))),[name,setName]=useState(initialName),[selected,setSelected]=useState(initial.find(s=>s.id==='screening_pending')?.id??initial[0]?.id);
  const [saving,setSaving]=useState(false),[error,setError]=useState('');
  const [history,setHistory]=useState<{steps:Workflow;selected:string}[]>([]);
  const [preview,setPreview]=useState(false);
  function setSteps(next:Workflow){
    setHistory(previous=>[...previous.slice(-49),{steps,selected}]);
    replaceSteps(next);
    setError('');
  }
  function undo(){
    const last=history[history.length-1];
    if(!last)return;
    replaceSteps(last.steps);setSelected(last.selected);setHistory(history.slice(0,-1));setError('');
  }
  const [trial,setTrial]=useState<Results>({});
  const step=steps.find(s=>s.id===selected)??steps[0],library=defaultWorkflow(stages);
  const suggestions: Step['activities'][number][] = [...new Map([...steps.flatMap(s=>s.activities),...[
    ['L2 interview','Interview'],['Assignment','Assignment'],['Portfolio review','Review'],['Reference check','Custom check'],
  ].map(([name,type])=>({id:name,name,type:type as Step['activities'][number]['type']}))].filter(a=>a.name).map(a=>[a.name,a])).values()];
  const protectedStep=fixedStep(step),side=step.id==='out';
  const patch=(changes:Partial<Step>)=>setSteps(steps.map(s=>s===step?{...s,...changes}:s));
  function addNext(source:Step, addition:Step){
    const from=steps.indexOf(source);
    const existing=steps.find(s=>s.id===addition.id);
    if(existing){
      if(!canConnect(steps,source,existing))return;
      const routes=source.next??initialRoutes(steps,source);
      if(!routes.includes(existing.id))setSteps(steps.map(s=>s===source?{...s,next:[...routes,existing.id]}:s));
      return;
    }
    const origin=stageCell(steps,from);
    let x=Math.min(origin.x+1,100), y=origin.y;
    while(steps.some(s=>s.cell?.x===x && s.cell.y===y)){
      if(y<40)y++; else {y=0;x=(x+1)%101;}
    }
    const added={...addition,cell:{x,y},next:[]};
    const next=[...steps];next.splice(from+1,0,added);
    if(!canConnect(next,source,added))return;
    const routes=source.next??initialRoutes(steps,source);
    setSteps(next.map(s=>s===source?{...s,next:[...routes,added.id]}:s));
    setSelected(added.id);
  }
  function removeStep(s:Step){
    if(s===steps[0] || fixedStep(s) || s.id==='out')return;
    setSteps(steps.filter(t=>t!==s).map(t=>({...t,next:t.next?.filter(id=>id!==s.id)})));
    setSelected(steps[Math.max(0,steps.indexOf(s)-1)].id);
  }
  async function save(){
    const issue=workflowIssue(steps,stages);
    if(steps.some(s=>!s.name.trim()||s.activities.some(a=>!a.name.trim())||s.statuses.some(t=>!t.name.trim()))){setError('Give each stage, status and activity a name.');return}
    if(!name.trim()||issue){setError(issue??'Name this workflow first.');return}
    setSaving(true);setError('');
    const res=await post<{template:Template}>(ctx,{action:'save',base:base?.id??null,name:name.trim(),steps});
    setSaving(false);if(!res.ok){setError(res.error);return}onSaved(res.data.template);
  }
  return <Dialog open size="xl" labelId="workflow-editor" title="Configure pipeline" description={base?'Saving a revision leaves other positions on their current version.':'Build a reusable pipeline from your organization’s stages.'} onClose={()=>{if(!saving)onClose()}}
    footer={<><button className={BTN_GHOST} disabled={saving} onClick={onClose}>Cancel</button><button className={BTN_PRIMARY} disabled={saving} onClick={()=>void save()}>{libraryOnly?'Save workflow':'Save for position'}</button></>}>
    <fieldset disabled={saving} className="min-w-0"><details><summary className="cursor-pointer text-sm">Workflow details</summary><button className={BTN_GHOST} onClick={onLibrary}>Workflow library</button><label className={LABEL}>Workflow name<input className={INPUT} value={name} maxLength={80} disabled={!!base} onChange={e=>setName(e.target.value)} placeholder="e.g. Intern hiring"/></label></details>
    <div className="mt-4 grid gap-3">
      <section><div className="mb-2 flex flex-wrap items-center gap-2"><h3 className="mr-auto font-semibold">{name || 'Stages'}</h3>
        <button className={BTN_GHOST} disabled={!history.length || preview} onClick={undo}><Undo2 size={16}/>Undo</button>
        <button className={BTN_SECONDARY} aria-pressed={preview} onClick={()=>setPreview(!preview)}><Eye size={16}/>{preview?'Back to editing':'Preview'}</button>
      </div>
      {preview && <div className={WELL+' mb-2 p-3'}><strong>Next stages from {step.name}</strong>
        {step.activities.length>0 && <fieldset className="mt-2 grid gap-1"><legend className={LABEL}>{step.rule==='any'?'Pass any one activity':'Pass all activities'} to advance</legend>
          {step.activities.map(a=><label key={a.id}><input type="checkbox" checked={trial[a.id]==='Passed'}
            onChange={e=>setTrial({...trial,[a.id]:e.target.checked?'Passed':'Pending'})}/> {a.name||'Activity'} passed</label>)}
        </fieldset>}
        <div className="mt-2 flex flex-wrap gap-2">{(()=>{
          const routes=nextChoices(workflowStages(steps,stages),step.statuses.find(t=>t.kind==='active')?.key??step.statuses[0].key);
          return routes.length ? routes.map(t=><button key={t.key} disabled={step.activities.length>0 && !ruleSummary(step,trial).done} className={BTN_SECONDARY} onClick={()=>setSelected(t.groupId!)}>{t.column??t.name}</button>) : <span>No manual next stage.</span>;
        })()}</div></div>}
      <WorkflowCanvas key={preview?'preview':'edit'} steps={steps} selected={step.id} onSelect={setSelected} onChange={preview?undefined:setSteps}
        library={library} onPreview={s=>{setSelected(s.id);setPreview(true);}} onAdd={addNext} onRemove={removeStep}/></section>
      {!preview && <section className={CARD+' space-y-4 p-4'}><strong>{step.name}</strong>
      {step.next && <div className="flex flex-wrap items-center gap-2"><span className={LABEL}>Next stages</span>
        {step.next.map(id=><button type="button" className={BTN_SECONDARY} key={id} aria-label={'Disconnect '+steps.find(s=>s.id===id)?.name} onClick={()=>patch({next:step.next?.filter(v=>v!==id)})}>{steps.find(s=>s.id===id)?.name}<X size={14}/></button>)}
        <select aria-label="Connect to stage" className={INPUT+' w-auto'} value="" onChange={e=>patch({next:[...(step.next??[]),e.target.value]})}>
        <option value="">Connect to…</option>{steps.filter(t=>canConnect(steps,step,t)&&!step.next?.includes(t.id)).map(t=><option key={t.id} value={t.id}>{t.name}</option>)}</select></div>}
      <details><summary className="cursor-pointer font-semibold">Board statuses ({step.statuses.length})</summary><div className="mt-2 space-y-2">{step.statuses.map((s,i)=><div key={s.key} className="flex items-center gap-1">
        <input aria-label={'Status name '+(i+1)} className={INPUT} value={s.name} disabled={protectedStep} maxLength={80} onChange={e=>patch({statuses:step.statuses.map((t,j)=>j===i?{...t,name:e.target.value}:t)})}/>
        <select aria-label={'Status kind '+(i+1)} className={INPUT+' max-w-32'} disabled={protectedStep||!s.key.startsWith('wf_')||side} value={s.kind} onChange={e=>patch({statuses:step.statuses.map((t,j)=>j===i?{...t,kind:e.target.value as typeof s.kind}:t)})}>{(side?['out']:['active','selected','rejected','neutral']).map(k=><option key={k}>{k}</option>)}</select>
        {!protectedStep&&<button className={BTN_GHOST} aria-label={'Remove status '+s.name} disabled={step.statuses.length===1} onClick={()=>patch({statuses:step.statuses.filter(t=>t!==s)})}><X className="size-4"/></button>}</div>)}
        {!protectedStep&&<button className={BTN_SECONDARY} onClick={()=>patch({statuses:[...step.statuses,{key:localKey(),name:'New status',kind:side?'out':'active'}]})}>Add status</button>}</div></details>
      {!side&&<details><summary className="cursor-pointer font-semibold">Activities and completion rules</summary><div className="flex flex-wrap items-center justify-between gap-2"><button className={BTN_SECONDARY} onClick={()=>patch({activities:[...step.activities,{id:crypto.randomUUID(),name:'',type:'Interview'}]})}><Plus className="size-4"/>Add activity</button></div>
      <datalist id="pipeline-activity-library">{suggestions.map(a=><option key={a.name} value={a.name}/>)}</datalist>
      {step.activities.map((a,i)=><div key={a.id} className={WELL+' space-y-2 p-3'}><label className={LABEL}>Activity name<input className={INPUT} value={a.name} list="pipeline-activity-library" placeholder="Choose an activity or type a name" maxLength={60} onChange={e=>{const name=e.target.value;const suggestion=suggestions.find(v=>v.name===name);patch({activities:step.activities.map((t,j)=>i===j?{...t,name,type:suggestion?.type??t.type}:t)})}}/></label>
        <div className="flex flex-wrap items-center gap-1"><select aria-label={'Activity type '+(i+1)} className={INPUT+' w-auto'} value={a.type} onChange={e=>patch({activities:step.activities.map((t,j)=>i===j?{...t,type:e.target.value as typeof a.type}:t)})}>{activityKinds.map(k=><option key={k}>{k}</option>)}</select>
        {[-1,1].map(delta=><button key={delta} aria-label={delta<0?'Move activity earlier':'Move activity later'} className={BTN_GHOST} disabled={!step.activities[i+delta]} onClick={()=>{const acts=[...step.activities];[acts[i],acts[i+delta]]=[acts[i+delta],acts[i]];patch({activities:acts})}}>{delta<0?'↑':'↓'}</button>)}
        <button className={BTN_GHOST} onClick={()=>patch({activities:step.activities.filter(t=>t!==a)})}>Remove</button></div></div>)}
      {step.activities.length>0&&<><fieldset className={WELL+' p-3'}><legend className="text-sm font-semibold">Complete this stage when candidates</legend>{(['any','all'] as const).map(rule=><label key={rule} className="mr-4 inline-flex items-center gap-1"><input type="radio" name="workflow-rule" checked={step.rule===rule} onChange={()=>patch({rule})}/>{rule==='any'?'Pass any one activity':'Pass all activities'}</label>)}</fieldset>
      <details><summary className="cursor-pointer font-semibold">Test this rule</summary>{step.activities.map(a=><label key={a.id} className={LABEL}>{a.name||'Activity'}<select className={INPUT} value={trial[a.id]??'Pending'} onChange={e=>setTrial({...trial,[a.id]:e.target.value as Outcome})}>{outcomes.filter(v=>v!=='Submitted'||a.type==='Assignment').map(v=><option key={v}>{v}</option>)}</select></label>)}<p role="status" className="mt-2 text-sm">{ruleSummary(step,trial).text}</p></details></>}
      {protectedStep&&<p className="text-xs text-text-secondary">Existing approval, salary and offer requirements still apply.</p>}</details>}
      </section>}</div>{error&&<p role="alert" className="mt-3 text-error">{error}</p>}</fieldset>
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
