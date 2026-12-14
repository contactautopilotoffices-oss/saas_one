import type { MessageEdits } from "./message-edits";
import { channelEnabled } from "./hrms-notifications";
import { emailLayout, textHtml, validUrl, workflowCopy } from './workflow-email';
import type { SupabaseClient } from '@supabase/supabase-js';
import { loadRecruitmentConfig } from './requisitions';
import { fillTemplate,whatsappParams,type PlaceholderValues } from './outreach-settings';
import { canContactCandidate } from './candidate-consent';
import { markContacted } from './audit';
import { CandidateActionError } from './records';
import type { Actor } from './actions';
import { parsePhone } from './normalize';
import type { FlowDeps } from './hiring';
export async function candidateFlowMessage(client:SupabaseClient,orgId:string,deps:Pick<FlowDeps,'sendEmail'|'sendWhatsApp'>,event:string,candidateId:string,values:PlaceholderValues,attachments?:Parameters<FlowDeps['sendEmail']>[3],actor?:Actor,edits?:MessageEdits){
 if(!await canContactCandidate(client,orgId,candidateId))return 0;
 const config=await loadRecruitmentConfig(client,orgId);
 const person=await client.from('candidates').select('full_name,email,phone').eq('organization_id',orgId).eq('id',candidateId).maybeSingle();if(person.error)throw person.error;if(!person.data)return 0;
 const v={company:config.outreach.companyName,full_name:person.data.full_name,first_name:person.data.full_name?.split(' ')[0],...values};
 const plans=[];
 for(const channel of ['email','whatsapp'] as const){
  if(!channelEnabled(config.outreach,event,channel))continue;
  if(channel==='email'&&!person.data.email || channel==='whatsapp'&&(!deps.sendWhatsApp||!person.data.phone))continue;
  const t=config.outreach.templates.find(t=>t.id===`${channel==='email'?'email':'wa'}_${event}`&&t.channel===channel);if(!t)continue;
  const text=channel==='email' && edits?.email ? edits.email : t;
  const rendered=channel==='whatsapp'?{...v,...edits?.fields}:v;
  const body=fillTemplate(text.body,rendered),subject=fillTemplate(text.subject??'',rendered),params=whatsappParams(t,rendered);
  const gaps=[...new Set([...body.gaps,...subject.gaps,...(channel==='whatsapp'?params.gaps:[])])];
  if(gaps.length)throw new CandidateActionError(400,`Fill these template details: ${gaps.join(', ')}`);
  plans.push({channel,templateId:t.id,buttonLabel:t.buttonLabel,body:body.text,subject:subject.text,campaign:t.campaign,params:params.params});
 }
 let sent=0,emailAttempted=false;
 for(const plan of plans){
  let html = '';
  if (plan.channel === 'email') {
    const contact = values.recruiter_contact?.trim();
    const contactUrl = contact?.includes('@') ? `mailto:${contact}`
      : contact && /^[+\d\s()-]+$/.test(contact) ? `tel:${contact.replace(/[\s()-]/g, '')}` : null;
    const destinations: [string | null | undefined, string][] = [
      [values.screening_link, 'Open screening questions'], [values.interview_page, 'View interview details'],
      [values.loi_link, 'Review offer'], [values.assignment_link, 'View assignment'], [values.documents_link, 'View document request'],
      [contactUrl, 'Contact recruitment'], [values.action_link, 'View offer details'], [config.outreach.companyProfileUrl, 'View company profile'],
    ];
    const action = destinations.find(([url]) => url && validUrl(url));
    if (!action?.[0]) throw new CandidateActionError(400, 'Add a valid destination for the recruitment email before sending.');
    html = emailLayout(config.outreach.companyName, plan.subject, textHtml(plan.body), [{url: action[0], label: plan.buttonLabel || action[1]}]);
  }
  const recipient=plan.channel==='email'?person.data.email:person.data.phone;
  const reserved=await client.from('recruitment_message_log').insert({organization_id:orgId,candidate_id:candidateId,channel:plan.channel,kind:event,recipient,subject:plan.subject,template_id:plan.templateId,content:plan.body,sent_by:actor?.id??null,sent_by_name:actor?.name??'System',status:'pending'}).select('id').single();
  if(reserved.error||!reserved.data)throw new CandidateActionError(503,'Message stopped: its history could not be saved.');
  let ok=false,error:string|null=null,uncertain=false;
  try{
   if (plan.channel === 'email') {
     emailAttempted = true;
     await deps.sendEmail(recipient, plan.subject, html, attachments);
     ok = true;
   }
   else {const phone=parsePhone(recipient).key;if(!phone)error='No valid mobile number';else{const r=await deps.sendWhatsApp!({phone:`91${phone}`,campaignName:plan.campaign??'',templateParams:plan.params,userName:person.data.full_name});ok=r.success;error=r.error??null;}}
  }catch(e){uncertain=true;error=e instanceof Error?e.message:'Delivery outcome unknown';}
  const saved=await client.from('recruitment_message_log').update({status:ok?'sent':uncertain?'unknown':'failed',error}).eq('organization_id',orgId).eq('id',reserved.data.id);
  if(saved.error)throw new CandidateActionError(503,'Delivery was attempted; check the pending message before retrying.');
  if(ok){sent++;await markContacted(client,orgId,candidateId);}
  // A definite WhatsApp refusal may fall back to email; uncertain delivery is reviewed first.
  if (!ok && !uncertain && plan.channel === 'whatsapp' && !emailAttempted && person.data.email && channelEnabled(config.outreach,event,'email')) {
    const templateId = 'email_channel_fallback';
    const copy = workflowCopy(config.outreach, templateId, { ...v, event_details: plan.body });
    plans.push({ ...plan, ...copy, channel: 'email', templateId });
  }
 }
 return sent;
}
export function interviewCalendar(id:string,at:string,summary:string,location:string,cancelled=false){
 const escape=(s:string)=>s.replace(/\\/g,'\\\\').replace(/\r?\n/g,'\\n').replace(/[,;]/g,'\\$&');
 const stamp=(d:Date)=>d.toISOString().replace(/[-:]/g,'').replace(/\.\d{3}/,'');
 const start=new Date(at);const content=['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//Autopilot//Recruitment//EN',`METHOD:${cancelled?'CANCEL':'REQUEST'}`,'BEGIN:VEVENT',`UID:${id}@autopilot.local`,`DTSTAMP:${stamp(new Date())}`,`SEQUENCE:${Math.floor(Date.now()/1000)}`,`DTSTART:${stamp(start)}`,`DTEND:${stamp(new Date(+start+3600000))}`,`SUMMARY:${escape(summary)}`,`LOCATION:${escape(location)}`,`STATUS:${cancelled?'CANCELLED':'CONFIRMED'}`,'END:VEVENT','END:VCALENDAR',''].join('\r\n');
 return {filename:'interview.ics',content:Buffer.from(content),contentType:'text/calendar; charset=utf-8'};
}
