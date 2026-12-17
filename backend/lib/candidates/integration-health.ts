import {loadHrRules,permits} from './hr-routing';
import { channelEnabled } from "./hrms-notifications";
import { workflowEmail, textHtml } from './workflow-email';
import {z} from 'zod';
import type {SupabaseClient} from '@supabase/supabase-js';
import {defaultFlowDeps,type FlowDeps} from './hiring';
import {loadRecruitmentConfig} from './requisitions';
import {MAIL_CONNECTIONS,resumeMailFolders} from './resume-mail';
import {indiaDay} from './workdays';
export async function checkIntegrationHealth(client:SupabaseClient,orgId:string,deps:FlowDeps=defaultFlowDeps(orgId),now=new Date()){
 const day=indiaDay(now);const existing=await client.from('recruitment_integration_health').select('system').eq('organization_id',orgId).eq('checked_on',day);if(existing.error)throw existing.error;if(existing.data?.length)return alertFailures(client,orgId,deps,now);
 const [mail,master,failures]=await Promise.all([client.from(MAIL_CONNECTIONS).select('id,last_error').eq('organization_id',orgId).eq('active',true),client.from('recruitment_employee_master').select('imported_at').eq('organization_id',orgId).order('imported_at',{ascending:false}).limit(1),client.from('recruitment_message_log').select('id',{head:true,count:'exact'}).eq('organization_id',orgId).eq('status','failed').gte('created_at',new Date(+now-86400000).toISOString())]);
 const checks:{system:string;status:'ready'|'fallback'|'failed';detail:string}[]=[
 {system:'Qandle',status:master.error||!master.data?.length?'failed':+now-+new Date(master.data[0].imported_at)>2*86400000?'failed':'fallback',detail:'File mode: upload the latest scheduled Qandle employee export; joining uses the mapped import template.'},
 {system:'Calendar',status:'fallback',detail:'Recruiter-entered slots and invitations. Connect Google/Zoho under Email → Integrations, then use interview calendar sync; external free/busy is not used for slot suggestions.'},
 {system:'Video',status:'fallback',detail:'Built-in meeting links or recruiter-provided links; Meet/Zoom OAuth is not connected.'},
 {system:'E-signature',status:'fallback',detail:'Connect Zoho Sign under Email → Integrations. Prepare the approved PDF from the offer, review and send in Zoho Sign, then check status and download the signed PDF.'},
 {system:'Job portals',status:'fallback',detail:'Portal alert forwarding and manual uploads; no direct portal API.'},
 {system:'WFM',status:'fallback',detail:'Recruitment tasks and reminders are held inside this module.'},
 {system:'Messaging',status:failures.error||failures.count?'failed':'fallback',detail:failures.count?'Recent message delivery failures: use email fallback and review message history.':'No recent recorded failures. Provider delivery and WhatsApp approval still depend on configured credentials.'}
 ];
 let mailboxFailure=!!mail.error;
 for(const connection of mail.data??[]){try{if(connection.last_error)mailboxFailure=true;else await resumeMailFolders(client,orgId,connection.id);}catch{mailboxFailure=true;}}
 checks.push({system:'Email',status:mailboxFailure?'failed':mail.data?.length?'ready':'fallback',detail:mailboxFailure?'Mailbox check failed. Reconnect the mailbox; upload resumes manually until restored.':mail.data?.length?'Mailbox provider read check passed.':'No intake mailbox connected; use forwarding or manual upload.'});
 const rows=checks.map(c=>({...c,organization_id:orgId,checked_on:day}));const saved=await client.from('recruitment_integration_health').insert(rows);if(saved.error?.code==='23505')return;if(saved.error)throw saved.error;
 await alertFailures(client,orgId,deps,now);
}
async function alertFailures(client:SupabaseClient,orgId:string,deps:FlowDeps,now:Date){
 const day=indiaDay(now),stamp=now.toISOString();
 const config=await loadRecruitmentConfig(client,orgId);
 if(!channelEnabled(config.outreach,'integration_alert','email') && !channelEnabled(config.outreach,'integration_alert','app'))return;
 const claim=await client.from('recruitment_integration_health').update({alerted_at:stamp}).eq('organization_id',orgId).eq('checked_on',day).eq('status','failed').is('alerted_at',null).select('system,detail');if(claim.error)throw claim.error;if(!claim.data?.length)return;
 try{
 const ids=[config.hrHead.userId,config.hrHead.backupUserId].filter((id):id is string=>!!id);
 const developers=await client.from('organization_memberships').select('user_id').eq('organization_id',orgId).eq('is_active',true).in('role',['tech','system_admin']);if(developers.error)throw developers.error;
 const rules=await loadHrRules(client,orgId);
 const recipients=[...new Set([...ids,...(developers.data??[]).map(d=>d.user_id)])].filter(id=>permits(rules,id,'integration_alert'));
 const configured=(process.env.RECRUITMENT_DEVELOPER_ALERT_EMAILS??'').split(',').map(s=>s.trim()).filter(Boolean);
 if(configured.some(email=>!z.email().safeParse(email).success))throw new Error('RECRUITMENT_DEVELOPER_ALERT_EMAILS contains an invalid email.');
 if(!developers.data?.length&&!configured.length)throw new Error('Configure a Tech membership or RECRUITMENT_DEVELOPER_ALERT_EMAILS for developer alerts.');
 const users=await client.from('users').select('email').in('id',recipients);if(users.error)throw users.error;
 const message=claim.data.map(c=>`${c.system}: ${c.detail}`).join('\n');if(channelEnabled(config.outreach,'integration_alert','app'))await deps.notifyInApp?.(recipients,{organizationId:orgId,title:'Recruitment integration check failed',message});
 const mail = workflowEmail(config.outreach, 'integration_alert', 'Recruitment integration check failed', textHtml(message),
   { url: `${deps.appUrl}/${orgId}/recruitment?view=settings`, label: 'Review recruitment settings' });
 if(channelEnabled(config.outreach,'integration_alert','email')) for(const email of new Set([...configured,...(users.data??[]).flatMap(u=>u.email?[u.email]:[])]))await deps.sendEmail(email,mail.subject,mail.html);
 }catch(error){await client.from('recruitment_integration_health').update({alerted_at:null}).eq('organization_id',orgId).eq('checked_on',day).eq('alerted_at',stamp);throw error;}
}
