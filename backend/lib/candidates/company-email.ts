import type {SupabaseClient} from '@supabase/supabase-js';
import {connection,grant} from './resume-mail';
import {ZohoMailService} from '@/backend/services/zohoMailService';
import {CandidateActionError} from './records';
export async function companyEmail(db:SupabaseClient,orgId:string,to:string,subject:string,html:string,attachments?:{filename:string;content:Buffer;contentType?:string}[]){
 const setting=await db.from('organization_settings').select('recruitment_sender_mailbox_id').eq('organization_id',orgId).maybeSingle();if(setting.error)throw new CandidateActionError(503,'Apply the recruitment provider migration before sending workflow email.');
 const id=setting.data?.recruitment_sender_mailbox_id;
 if(!id){const {EmailService}=await import('@/backend/services/EmailService');if(!await EmailService.sendEmail({to,subject,html,attachments}))throw new Error('Email delivery failed.');return;}
 const c=await connection(db,orgId,id);if(!c.active||!c.can_send)throw new CandidateActionError(409,'Reconnect and resume the configured company mailbox with send permission.');
 await ZohoMailService.sendMessageWithGrant(grant(c,db),{from:c.address,to,subject,body:html,html:true,attachments});
}
export async function setCompanyMailbox(db:SupabaseClient,orgId:string,id:string){const c=await connection(db,orgId,id);if(!c.active||!c.can_send||!c.refresh_token_enc)throw new CandidateActionError(409,'Connect and resume this mailbox for sending first.');const r=await db.from('organization_settings').upsert({organization_id:orgId,recruitment_sender_mailbox_id:id},{onConflict:'organization_id'});if(r.error)throw r.error;return{ok:true};}
