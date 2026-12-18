import { z } from 'zod';
import { boardColumns, sideStages, STAGE_KEY, type StageDef } from './stage-list';

const name = z.string().trim().min(1).max(80);
export const activityKinds = ['Interview', 'Assignment', 'Review', 'Custom check'] as const;
export const outcomes = ['Pending', 'Submitted', 'Passed', 'Failed'] as const;
export type Outcome = typeof outcomes[number];
export type Results = Record<string, Outcome>;
const status = z.object({ key: z.string().regex(STAGE_KEY), name, kind: z.enum(['active','selected','rejected','neutral','out']) });
const activity = z.object({ id: z.uuid(), name: name.max(60), type: z.enum(activityKinds) });
export const workflowSchema = z.array(z.object({
  id: z.string().regex(STAGE_KEY), name, statuses: z.array(status).min(1).max(100),
  cell: z.object({ x: z.number().int().min(0).max(100), y: z.number().int().min(0).max(40) }).optional(),
  next: z.array(z.string().regex(STAGE_KEY)).max(80).optional(),
  rule: z.enum(['any','all']), activities: z.array(activity).max(32),
})).min(1).max(80);
export type Workflow = z.infer<typeof workflowSchema>;
export type Step = Workflow[number];
export type Template = { id: string; family: string; revision: number; name: string; steps: Workflow };
export type WorkflowBoard = { templates: Template[]; applied: Template | null; canEdit: boolean; results: Record<string,Results> };
export const localKey = () => 'wf_' + crypto.randomUUID().replaceAll('-','');

export function defaultWorkflow(stages: StageDef[]): Workflow {
  const columns = boardColumns(stages);
  const side = sideStages(stages);
  return [...columns,...(side.length ? [{name:'Out of the flow',stages:side}] : [])].map(c => ({
    id: c.stages[0].kind === 'out' ? 'out' : c.stages[0].key, name:c.name, rule:'all', activities:[],
    statuses:c.stages.map(s => ({key:s.key,name:s.name,kind:s.kind==='progress' ? (s.tone==='green'?'selected':s.tone==='grey'?'neutral':'active') : s.kind})),
  }));
}
const fixedKeys = ['sourced','salary_pending','salary_completed','pending_approval','approval_granted','offer','joined'];
export function fixedStep(step: Step) { return step.statuses.some(s=>fixedKeys.includes(s.key)); }
export function stepFor(steps: Workflow, key: string) { return steps.find(g=>g.statuses.some(s=>s.key===key)); }
export function eligibleDestination(step: Step, key: string) {
  return (!fixedStep(step) || key==='sourced') && step.statuses.some(s=>s.key===key && s.kind!=='selected' && s.kind!=='rejected');
}
export function canConnect(steps: Workflow, from: Step, to: Step) {
  if (from.id === to.id || from.id === 'out' || to.id === 'out' || to === steps[0]) return false;
  if (fixedStep(from) && from !== steps[0]) return false;
  return !fixedStep(to) || to === steps.slice(1).find(fixedStep);
}

export function initialRoutes(steps: Workflow, from: Step) {
  const following = steps[steps.indexOf(from) + 1];
  const ids = following && following.id !== 'out' ? [following.id] : [];
  if (from.statuses.some(s => ['screening','screening_pending'].includes(s.key))) {
    const assignment = stepFor(steps, 'l2_pending');
    if (assignment && !ids.includes(assignment.id)) ids.push(assignment.id);
  }
  return ids;
}

export function stageCell(steps: Workflow, index: number) {
  const stacked = steps.findIndex((s,i) => i > 0 && s.id === 'l2_pending' && steps[i-1].id === 'l1_pending');
  return steps[index].cell ?? {x: index - Number(stacked >= 0 && index >= stacked), y: index === stacked ? 1 : 0};
}

function duplicates(values: string[]) { return new Set(values.map(s=>s.toLowerCase())).size!==values.length; }
export function workflowIssue(steps: Workflow, orgStages: StageDef[]): string | null {
  const originals=defaultWorkflow(orgStages);
  const keys=steps.flatMap(s=>s.statuses.map(x=>x.key));
  if(duplicates(keys)||duplicates(steps.map(s=>s.id))||duplicates(steps.map(s=>s.name))||duplicates(steps.flatMap(s=>s.activities.map(a=>a.id)))) return 'Each stage, status key and activity ID must be unique.';
  if (duplicates(steps.filter(s=>s.cell).map(s=>s.cell!.x+','+s.cell!.y))) return 'Place each stage in its own space on the board.';
  const fixed=originals.filter(fixedStep);
  if(steps.filter(fixedStep).map(s=>s.id).join()!==fixed.map(s=>s.id).join() || steps[0].id!==originals[0]?.id) return 'Keep the starting stage and built-in workflow stages in their original order.';
  const salary=steps.findIndex(s=>s.statuses.some(x=>x.key==='salary_pending'));
  for(const [i,s] of steps.entries()){
    if (s.next && (duplicates(s.next) || s.next.some(id => !steps.some(to => to.id === id && canConnect(steps, s, to))))) return 'Choose a valid destination for each connection.';
    const old=originals.find(x=>x.id===s.id);
    if(!old && !/^wf_[a-f0-9]{32}$/.test(s.id))return 'Choose an existing stage or create a custom stage.';
    if(fixedStep(s) && (!old || s.name!==old.name || s.statuses.length!==old.statuses.length || s.statuses.some((t,j)=>t.key!==old.statuses[j].key || t.name!==old.statuses[j].name || t.kind!==old.statuses[j].kind)))return 'The built-in workflow statuses are managed by recruitment.';
    if(s.id==='out' && (i!==steps.length-1||s.activities.length))return 'Out-of-flow statuses belong at the end and have no passing rules.';
    if(salary>=0 && i>salary && !fixedStep(s) && s.id!=='out')return 'Place custom rounds before salary discussion.';
    if(s.id!=='out' && !s.statuses.some(t=>t.kind!=='rejected'&&t.kind!=='out'))return 'Keep an active status in each stage.';
    if(duplicates(s.activities.map(a=>a.name))||duplicates(s.statuses.map(t=>t.name)))return 'Use distinct activity and status names within each stage.';
    for(const t of s.statuses){
      const source=stepFor(originals,t.key);
      if((source && source.id!==s.id)||(!source && !/^wf_[a-f0-9]{32}$/.test(t.key)))return 'Use a status from this stage or create a custom status.';
      if((t.kind==='out')!==(s.id==='out'))return 'Keep out-of-flow statuses in their own section.';
      const built=source?.statuses.find(x=>x.key===t.key);
      if(built && built.kind!==t.kind)return 'Keep the outcome type of existing organization statuses.';
    }
  }
  if (steps.some(s => s.next !== undefined)) {
    const seen = new Set<string>();
    const pending = [steps[0]];
    while (pending.length) {
      const current = pending.pop()!;
      if (seen.has(current.id)) continue;
      seen.add(current.id);
      const next = current.next ?? initialRoutes(steps,current);
      pending.push(...steps.filter(s => next.includes(s.id) && !seen.has(s.id)));
    }
    const missing = steps.find(s => s.id !== 'out' && !seen.has(s.id));
    if (missing) return 'Connect '+missing.name+' to a route from '+steps[0].name+'.';
  }
  return null;
}
export function workflowStages(steps: Workflow, org: StageDef[]): StageDef[] {
  return steps.flatMap(g=>g.statuses.map(s=>{
    const base=org.find(x=>x.key===s.key);
    const routes = g.next?.flatMap(id => steps.find(t => t.id === id)?.statuses.filter(t => t.kind !== 'out' && t.kind !== 'rejected').map(t => t.key) ?? []);
    return {key:s.key,name:s.name,routeKeys:routes,groupId:g.id,column:g.id==='out'?null:g.name,kind:s.kind==='out'||s.kind==='rejected'?s.kind:'progress',
      tone:base?.tone??(s.kind==='selected'?'green':s.kind==='rejected'?'red':s.kind==='active'?'amber':'grey'),
      whatsapp:base?.whatsapp??false,message:base?.message??null,needsRemark:base?.needsRemark??false,hidden:base?.hidden??false} satisfies StageDef;
  }));
}
export function ruleSummary(step: Step, results: Results) {
  const passed=step.activities.filter(a=>results[a.id]==='Passed');
  const done=step.activities.length>0 && (step.rule==='any'?passed.length>0:passed.length===step.activities.length);
  return {done,text:done?'Passed via '+passed.map(a=>a.name).join(', '):step.activities.some(a=>results[a.id]==='Submitted')?'Awaiting review':passed.length+' of '+step.activities.length+' passed'};
}

export function workflowInterviewRounds(steps: Workflow) {
  return [...new Set(steps.flatMap(step=>{
    const named=step.activities.filter(a=>a.type==='Interview').map(a=>a.name);
    if(named.length)return named;
    if(step.activities.length)return [];
    const first=step.statuses[0].key;
    const standard: Record<string,string>={l1_pending:'L1',l2_pending:'L2',l3_pending:'L3',director_pending:'Director',final_select:'Final',salary_pending:'Salary discussion'};
    return standard[first]?[standard[first]]:[];
  }))];
}
