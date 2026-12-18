import { randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { CandidateActionError } from './records';
import { allRows } from './paged-rows';
import { loadStages } from './stages';
import { defaultWorkflow, outcomes, workflowIssue, workflowSchema, workflowStages, type Template, type Results } from './pipeline-workflow';

const table='recruitment_pipeline_workflows';
const columns='id,family,revision,name,steps';
const id=z.uuid();
export const workflowAction=z.discriminatedUnion('action',[
  z.object({action:z.literal('save'),base:id.nullable(),name:z.string().trim().min(1).max(80),steps:workflowSchema}),
  z.object({action:z.literal('apply'),template:id.nullable(),expected:id.nullable(),moves:z.record(id,z.object({from:z.string().max(40),to:z.string().max(40)}))}),
  z.object({action:z.literal('review'),member:id,template:id,stage:z.string().max(40),activity:id,expected:z.enum(outcomes),result:z.enum(outcomes)}),
]);
function fail(error:{code?:string;message?:string}):never {
  if(error.code==='23505')throw new CandidateActionError(409,'This name is in use or another revision was saved. Refresh the workflow list.');
  if(error.code==='P4201')throw new CandidateActionError(409,error.message||'Refresh the workflow.');
  if(['42P01','42703','PGRST205','PGRST204','PGRST202'].includes(error.code??''))throw new CandidateActionError(503,'Apply the position pipeline workflows migration to enable this feature.');
  throw error;
}
export async function positionWorkflow(client:SupabaseClient,org:string,pos:string) {
  const {data,error}=await client.from('candidate_positions').select('pipeline_workflow_id').eq('organization_id',org).eq('id',pos).is('deleted_at',null).maybeSingle();
  if(error){
    if(['42703','PGRST204'].includes(error.code))return null;
    fail(error);
  }
  if(!data)throw new CandidateActionError(404,'Position not found.');
  if(!data.pipeline_workflow_id)return null;
  return template(client,org,data.pipeline_workflow_id);
}
async function template(client:SupabaseClient,org:string,key:string):Promise<Template>{
  const {data,error}=await client.from(table).select(columns).eq('organization_id',org).eq('id',key).maybeSingle();
  if(error)fail(error);
  if(!data)throw new CandidateActionError(404,'Workflow not found.');
  return data as Template;
}
export async function positionStageList(client:SupabaseClient,org:string,pos:string){
  const [base,applied]=await Promise.all([loadStages(client,org),positionWorkflow(client,org,pos)]);
  return applied?{...base,stages:workflowStages(applied.steps,base.stages)}:base;
}
export async function workflowBoard(client:SupabaseClient,org:string,pos:string){
  const applied=await positionWorkflow(client,org,pos);
  const revisions=await allRows<Template>((from,to)=>client.from(table).select(columns).eq('organization_id',org).order('revision',{ascending:false}).order('id').range(from,to)).catch(fail);
  const latest=new Map<string,Template>();
  for(const t of revisions)if(!latest.has(t.family))latest.set(t.family,t);
  const rows=applied?await allRows<{id:string;workflow_results:Results}>((from,to)=>client.from('candidate_position_members').select('id,workflow_results').eq('organization_id',org).eq('position_id',pos).is('deleted_at',null).order('id').range(from,to)):[];
  return {applied,templates:[...latest.values()].sort((a,b)=>a.name.localeCompare(b.name)),results:Object.fromEntries(rows.map(r=>[r.id,r.workflow_results]))};
}
export async function changeWorkflow(client:SupabaseClient,org:string,pos:string,by:string,action:z.infer<typeof workflowAction>){
  if(action.action==='review'){
    const {error}=await client.rpc('recruitment_review_pipeline_activity',{p_org:org,p_position:pos,p_member:action.member,p_workflow:action.template,p_stage:action.stage,p_activity:action.activity,p_expected:action.expected,p_result:action.result,p_by:by});
    if(error)fail(error);
    return {ok:true};
  }
  const {stages}=await loadStages(client,org);
  if(action.action==='save'){
    const issue=workflowIssue(action.steps,stages);
    if(issue)throw new CandidateActionError(400,issue);
    const base=action.base?await template(client,org,action.base):null;
    // Only an unchanged activity in the same stage and template may reuse a candidate's recorded result.
    const steps=action.steps.map(step=>({...step,activities:step.activities.map(a=>{
      const prior=base?.steps.find(s=>s.id===step.id)?.activities.find(t=>t.id===a.id);
      return prior?.name===a.name && prior.type===a.type ? a : {...a,id:randomUUID()};
    })}));
    // Two positions can still be using different revisions of the same family.
    let revision = 1;
    if (base) {
      const latest = await client.from(table).select('revision').eq('organization_id', org)
        .eq('family', base.family).order('revision', {ascending:false}).limit(1).single();
      if (latest.error) fail(latest.error);
      revision = latest.data.revision + 1;
    }
    const {data,error}=await client.from(table).insert({organization_id:org,name:base?.name??action.name,steps,created_by:by,...(base?{family:base.family,revision}:{})}).select(columns).single();
    if(error)fail(error);
    return {template:data as Template};
  }
  if(action.template){const t=await template(client,org,action.template);const issue=workflowIssue(t.steps,stages);if(issue)throw new CandidateActionError(409,'Update this workflow to match the current organization stages. '+issue);}
  const {error}=await client.rpc('recruitment_apply_pipeline_workflow',{p_org:org,p_position:pos,p_expected:action.expected,p_template:action.template,p_default:defaultWorkflow(stages),p_moves:action.moves,p_by:by});
  if(error)fail(error);
  return {ok:true};
}

/** The Positions tab needs the column labels and counts, without loading each position’s board. */
export async function positionFunnels(client:SupabaseClient,org:string,ids:string[]){
  const output=new Map<string,{name:string;keys:string[]}[]>();
  const {data,error}=await client.from('candidate_positions').select('id,pipeline_workflow_id').eq('organization_id',org).in('id',ids);
  if(error){
    if(['42703','PGRST204'].includes(error.code))return output;
    fail(error);
  }
  const assigned=(data??[]).filter(p=>p.pipeline_workflow_id);
  if(!assigned.length)return output;
  const workflows=await client.from(table).select('id,steps').eq('organization_id',org).in('id',[...new Set(assigned.map(p=>p.pipeline_workflow_id))]);
  if(workflows.error)fail(workflows.error);
  for(const p of assigned){
    const w=workflows.data.find(t=>t.id===p.pipeline_workflow_id) as Pick<Template,'steps'>|undefined;
    if(w)output.set(p.id,w.steps.filter(g=>g.id!=='out').map(g=>({name:g.name,keys:g.statuses.filter(s=>s.kind!=='rejected').map(s=>s.key)})));
  }
  return output;
}
