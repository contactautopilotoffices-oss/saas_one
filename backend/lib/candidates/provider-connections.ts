import {randomBytes} from 'node:crypto';
import {z} from 'zod';
import type {SupabaseClient} from '@supabase/supabase-js';
import {encryptToken,decryptToken} from '../mail/token-crypto';
import {zohoApps,trustedZohoAccounts} from '../mail/oauth';
import {CandidateActionError} from './records';
import {canManageRecruitmentIntegration} from './access';

export const Provider=z.enum(['google_calendar','zoho_calendar','zoho_sign','google_drive','google_sheets']);
export type ProviderName=z.infer<typeof Provider>;
const TABLE='recruitment_provider_connections',STATES='recruitment_provider_oauth';
export const scopes=(p:ProviderName)=>p==='google_sheets'?'https://www.googleapis.com/auth/drive.file':p==='google_drive'?'https://www.googleapis.com/auth/drive.readonly':p==='google_calendar'?'https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.calendarlist.readonly':p==='zoho_calendar'?'ZohoCalendar.calendar.READ,ZohoCalendar.event.ALL':'ZohoSign.documents.CREATE,ZohoSign.documents.READ';
function credentials(p:ProviderName,id?:string){
 const apps=p.startsWith('google_')?[{clientId:process.env.RECRUITMENT_GOOGLE_CLIENT_ID,clientSecret:process.env.RECRUITMENT_GOOGLE_CLIENT_SECRET}]:[{clientId:process.env.RECRUITMENT_ZOHO_CLIENT_ID,clientSecret:process.env.RECRUITMENT_ZOHO_CLIENT_SECRET},...zohoApps()];
 const app=apps.find(a=>a.clientId&&a.clientSecret&&(!id||a.clientId===id));
 if(!app||!process.env.MAIL_TOKEN_KEY)throw new CandidateActionError(503,`Configure ${p.startsWith('google_')?'RECRUITMENT_GOOGLE':'RECRUITMENT_ZOHO'} client credentials and MAIL_TOKEN_KEY, then connect again.`);
 return app as {clientId:string;clientSecret:string};
}
function accounts(dc:string){const server=`https://accounts.zoho.${dc}`;if(!trustedZohoAccounts(server))throw new CandidateActionError(400,'Unsupported Zoho region.');return server;}
async function json(response:Response){if(response.status===204)return{};const body=await response.json().catch(()=>null);if(!response.ok||!body||body.error||(typeof body.code==='number'&&body.code!==0))throw new CandidateActionError(502,'Provider refused the request. Check permissions and reconnect if necessary.');return body;}
export async function startProvider(db:SupabaseClient,orgId:string,userId:string,requestUrl:string,provider:ProviderName){
 const app=credentials(provider),dc=(process.env.RECRUITMENT_ZOHO_DC||process.env.ZOHO_MAIL_APP_DC||process.env.ZOHO_MAIL_DC||'com').trim();
 const redirect=new URL('/api/candidates/providers/callback',requestUrl).href,state=randomBytes(32).toString('base64url');
 const saved=await db.from(STATES).insert({state,organization_id:orgId,created_by:userId,provider,redirect_uri:redirect,client_id:app.clientId,dc,expires_at:new Date(Date.now()+600000).toISOString()});if(saved.error)throw saved.error;
 const url=new URL(provider.startsWith('google_')?'https://accounts.google.com/o/oauth2/v2/auth':accounts(dc)+'/oauth/v2/auth');
 url.search=new URLSearchParams({client_id:app.clientId,redirect_uri:redirect,response_type:'code',scope:scopes(provider),access_type:'offline',prompt:'consent',state}).toString();return{url:url.href};
}
export async function finishProvider(db:SupabaseClient,userId:string,state:string,code:string,send:typeof fetch=fetch){
 if(!/^[\w-]{43}$/.test(state)||!code||code.length>2048)throw new CandidateActionError(400,'Invalid authorization response.');
 const claim=await db.from(STATES).update({consumed_at:new Date().toISOString()}).eq('state',state).eq('created_by',userId).is('consumed_at',null).gt('expires_at',new Date().toISOString()).select('*').maybeSingle();if(claim.error)throw claim.error;if(!claim.data)throw new CandidateActionError(400,'Authorization expired or was already used.');
 const s=claim.data,p=Provider.parse(s.provider),app=credentials(p,s.client_id);
 if(!await canManageRecruitmentIntegration(userId,s.organization_id,db))throw new CandidateActionError(403,'Recruitment integration access was removed.');
 const token=await json(await send(p.startsWith('google_')?'https://oauth2.googleapis.com/token':accounts(s.dc)+'/oauth/v2/token',{method:'POST',redirect:'error',signal:AbortSignal.timeout(15000),body:new URLSearchParams({grant_type:'authorization_code',code,redirect_uri:s.redirect_uri,client_id:app.clientId,client_secret:app.clientSecret})}));
 if(!token.refresh_token)throw new CandidateActionError(409,'No lasting access granted. Reconnect and approve offline access.');
 const saved=await db.from(TABLE).upsert({organization_id:s.organization_id,provider:p,client_id:app.clientId,refresh_token_enc:encryptToken(token.refresh_token),dc:s.dc,connected_by:userId,updated_at:new Date().toISOString()},{onConflict:'organization_id,provider'});if(saved.error)throw saved.error;return{orgId:s.organization_id as string,provider:p};
}
export async function providerGrant(db:SupabaseClient,orgId:string,p:ProviderName,send:typeof fetch=fetch){
 const result=await db.from(TABLE).select('*').eq('organization_id',orgId).eq('provider',p).single();if(result.error||!result.data)throw new CandidateActionError(409,`Connect ${p.replaceAll('_',' ')} in Recruitment Email → Integrations first.`);
 const c=result.data,app=credentials(p,c.client_id);
 if(p==='google_drive'&&(!c.connected_by||!await canManageRecruitmentIntegration(c.connected_by,orgId,db)))throw new CandidateActionError(403,'The Drive connection owner no longer has integration access. Reconnect.');
 const token=await json(await send(p.startsWith('google_')?'https://oauth2.googleapis.com/token':accounts(c.dc)+'/oauth/v2/token',{method:'POST',redirect:'error',signal:AbortSignal.timeout(15000),body:new URLSearchParams({grant_type:'refresh_token',refresh_token:decryptToken(c.refresh_token_enc),client_id:app.clientId,client_secret:app.clientSecret})}));
 if(typeof token.access_token!=='string')throw new CandidateActionError(502,'Provider did not return access. Reconnect.');
 const base=p==='google_drive'||p==='google_sheets'?'https://www.googleapis.com/drive/v3':p==='google_calendar'?'https://www.googleapis.com/calendar/v3':`https://${p==='zoho_sign'?'sign':'calendar'}.zoho.${c.dc}/api/v1`;
 return {calendarId:c.calendar_id as string|null,base,headers:{Authorization:`${p.startsWith('google_')?'Bearer':'Zoho-oauthtoken'} ${token.access_token}`},async request(path:string,init:RequestInit={}){return json(await send(base+path,{...init,headers:{...this.headers,...init.headers},redirect:'error',signal:AbortSignal.timeout(25000)}));}};
}
export async function listProviders(db:SupabaseClient,orgId:string){const r=await db.from(TABLE).select('provider,calendar_id,updated_at').eq('organization_id',orgId);if(r.error)throw r.error;return{connections:r.data};}
export async function providerCalendars(db:SupabaseClient,orgId:string,p:ProviderName){if(p==='zoho_sign'||p==='google_drive')throw new CandidateActionError(400,'Choose a calendar provider.');const g=await providerGrant(db,orgId,p);const r=await g.request(p.startsWith('google_')?'/users/me/calendarList':'/calendars');return{calendars:p.startsWith('google_')?(r.items??[]).filter((c:{accessRole:string})=>['owner','writer'].includes(c.accessRole)).map((c:{id:string;summary:string})=>({id:c.id,name:c.summary})):(r.calendars??[]).filter((c:{privilege?:string})=>!c.privilege||['owner','readwrite','admin'].includes(c.privilege)).map((c:{uid:string;name:string})=>({id:c.uid,name:c.name}))};}
export async function saveProviderCalendar(db:SupabaseClient,orgId:string,p:ProviderName,id:string){const {calendars}=await providerCalendars(db,orgId,p);if(!calendars.some((c:{id:string})=>c.id===id))throw new CandidateActionError(400,'Choose an accessible calendar.');const r=await db.from(TABLE).update({calendar_id:id}).eq('organization_id',orgId).eq('provider',p);if(r.error)throw r.error;return{ok:true};}
