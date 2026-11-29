import type {SupabaseClient} from '@supabase/supabase-js';
export interface MailAlert {id:string;subject:string;summary:string;priority:string;ownerId:string|null;ownerName:string|null;profiles:number}
export async function emailAlerts(db:SupabaseClient,orgId:string,now=new Date()):Promise<MailAlert[]> {
  const tasks=await db.from('recruitment_mail_tasks').select('id,latest_message_id,owner_id,starred,priority_override,ai_priority,ai_summary,ai_waiting,state,snoozed_until').eq('organization_id',orgId)
    .or(`state.eq.open,and(state.eq.snoozed,snoozed_until.lte.${now.toISOString()})`).order('last_message_at',{ascending:false}).limit(200);
  // Existing deployments can keep the dashboard working while the inbox migration is applied.
  if(tasks.error){if(['42P01','PGRST205'].includes(tasks.error.code))return [];throw tasks.error;}
  if(!tasks.data?.length)return [];
  const review=await db.from('recruitment_mail_profiles').select('message_id').eq('organization_id',orgId).eq('state','review').in('message_id',(tasks.data??[]).map(t=>t.latest_message_id));if(review.error)throw review.error;
  const reviewIds=new Set(review.data?.map(p=>p.message_id));
  const actionable=(tasks.data??[]).filter(t=>reviewIds.has(t.latest_message_id)||t.starred||(['urgent','important'].includes(t.priority_override??t.ai_priority)&&t.ai_waiting==='hr'));
  if(!actionable.length)return [];
  const messages=await db.from('recruitment_mail_messages').select('id,subject,direction,candidate_id').eq('organization_id',orgId).in('id',actionable.map(t=>t.latest_message_id));if(messages.error)throw messages.error;
  const owners=[...new Set(actionable.flatMap(t=>t.owner_id?[t.owner_id]:[]))];
  const users=owners.length?await db.from('users').select('id,full_name').in('id',owners):{data:[],error:null};if(users.error)throw users.error;
  const profiles=await db.from('recruitment_mail_profiles').select('message_id').eq('organization_id',orgId).eq('state','review').in('message_id',actionable.map(t=>t.latest_message_id));if(profiles.error)throw profiles.error;
  const linked=(messages.data??[]).flatMap(m=>m.candidate_id?[m.candidate_id]:[]);
  const removed=linked.length?await db.from('candidates').select('id').eq('organization_id',orgId).in('id',linked).not('removed_at','is',null):{data:[],error:null};if(removed.error)throw removed.error;
  const blocked=new Set(removed.data?.map(c=>c.id));
  return actionable.flatMap(t=>{
    const m=messages.data?.find(m=>m.id===t.latest_message_id);if(!m||m.direction!=='incoming'||blocked.has(m.candidate_id))return [];
    return [{id:m.id,subject:m.subject,summary:t.ai_summary,priority:t.priority_override??t.ai_priority,ownerId:t.owner_id,ownerName:users.data?.find(u=>u.id===t.owner_id)?.full_name??null,profiles:profiles.data?.filter(p=>p.message_id===m.id).length??0}];
  });
}
