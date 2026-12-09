import assert from 'node:assert/strict';
import {it,mock} from 'node:test';
import {readFileSync} from 'node:fs';
import {freshDb} from './db-stub';
import {pgliteSupabase} from './pglite-supabase';
import {startProvider,finishProvider,providerGrant,scopes} from '../../backend/lib/candidates/provider-connections';
import {calendarPayload,syncCalendar,prepareSignature,signatureStatus,signedPdf} from '../../backend/lib/candidates/provider-actions';
import {encryptToken} from '../../backend/lib/mail/token-crypto';
import {companyEmail,setCompanyMailbox} from '../../backend/lib/candidates/company-email';
import {ZohoMailService} from '../../backend/services/zohoMailService';
const org='11111111-1111-4111-8111-111111111111',other='33333333-3333-4333-8333-333333333333',user='22222222-2222-4222-8222-222222222222';
it('binds one-use OAuth to its user and org, encrypts refresh tokens, and refuses duplicate uncertain calendar writes',async()=>{
 const saved={...process.env};process.env.MAIL_TOKEN_KEY='test-only';process.env.RECRUITMENT_GOOGLE_CLIENT_ID='client';process.env.RECRUITMENT_GOOGLE_CLIENT_SECRET='secret';
 const db=await freshDb();try{
 await db.exec(readFileSync('supabase/migrations/20261122000002_recruitment_mail.sql','utf8'));
 await db.exec(readFileSync('supabase/migrations/20261129000010_recruitment_provider_connections.sql','utf8').replace(/^grant .* to service_role;$/gm,''));
 await db.query('insert into organizations(id) values($1),($2)',[org,other]);await db.query('insert into auth.users(id) values($1)',[user]);await db.query('insert into users(id) values($1)',[user]);await db.query("insert into organization_memberships(organization_id,user_id,role) values($1,$2,'hr')",[org,user]);const client=pgliteSupabase(db);
 const {url}=await startProvider(client,org,user,'https://app.test/recruitment','google_calendar'),auth=new URL(url),state=auth.searchParams.get('state')!;
 assert.equal(auth.searchParams.get('redirect_uri'),'https://app.test/api/candidates/providers/callback');assert.match(scopes('zoho_calendar'),/event.ALL/);
 let exchanges=0;const send=async()=>{exchanges++;return Response.json({access_token:'access',refresh_token:'private-refresh'});};
 await assert.rejects(finishProvider(client,other,state,'code',send),/expired|already/);assert.equal(exchanges,0);
 assert.equal((await finishProvider(client,user,state,'code',send)).orgId,org);await assert.rejects(finishProvider(client,user,state,'code',send),/expired|already/);
 const rows=(await db.query<{refresh_token_enc:string}>('select refresh_token_enc from recruitment_provider_connections')).rows;assert.notEqual(rows[0].refresh_token_enc,'private-refresh');
 const g=await providerGrant(client,org,'google_calendar',send);assert.equal(g.headers.Authorization,'Bearer access');await assert.rejects(providerGrant(client,other,'google_calendar',send),/Connect/);
 await db.query("update recruitment_provider_connections set calendar_id='primary'");
 const [person]=(await db.query<{id:string}>("insert into candidates(organization_id,full_name) values($1,'Candidate') returning id",[org])).rows;
 const [position]=(await db.query<{id:string}>("insert into candidate_positions(organization_id,title) values($1,'Engineer') returning id",[org])).rows;
 const id='44444444-4444-4444-8444-444444444444';await db.query("insert into recruitment_interviews(id,organization_id,candidate_id,position_id,at,at_local) values($1,$2,$3,$4,now(),'2026-12-01T10:00')",[id,org,person.id,position.id]);
 let writes=0;const fetchMock=mock.method(globalThis,'fetch',async(input:Parameters<typeof fetch>[0])=>{if(String(input).includes('oauth2'))return Response.json({access_token:'access'});writes++;throw Error('Connection lost after possible acceptance');});
 try{await assert.rejects(syncCalendar(client,org,'google_calendar',id),/Connection lost/);await assert.rejects(syncCalendar(client,org,'google_calendar',id),/unconfirmed/);assert.equal(writes,1);}finally{fetchMock.mock.restore();}
 const payload=calendarPayload('google_calendar',{id,round:'HR',at:'2026-12-01T10:00:00+05:30',venue:null},'Engineer');assert.deepEqual(payload.start,{dateTime:'2026-12-01T04:30:00.000Z'});
 process.env.RECRUITMENT_ZOHO_CLIENT_ID='zoho-client';process.env.RECRUITMENT_ZOHO_CLIENT_SECRET='zoho-secret';
 await db.query("insert into recruitment_provider_connections(organization_id,provider,client_id,refresh_token_enc,dc) values($1,'zoho_sign','zoho-client',$2,'in')",[org,encryptToken('sign-refresh')]);
 await db.query("update candidates set email='candidate@example.test' where id=$1",[person.id]);
 await db.query("insert into recruitment_requisitions(organization_id,position_id,role_title,status) values($1,$2,'Engineer','approved')",[org,position.id]);
 await db.query("update recruitment_interviews set status='done' where id=$1",[id]);
 const [offer]=(await db.query<{id:string}>("insert into recruitment_offers(organization_id,position_id,candidate_id,status,proposed_ctc,letter_file_name,letter_pdf_base64) values($1,$2,$3,'approved',600000,'offer.pdf',$4) returning id",[org,position.id,person.id,Buffer.from('%PDF-1.7 original').toString('base64')])).rows;
 let drafts=0;const signMock=mock.method(globalThis,'fetch',async(input:Parameters<typeof fetch>[0],init?:RequestInit)=>{
  const url=String(input);if(url.includes('/token'))return Response.json({access_token:'sign-access'});
  if(url.endsWith('/pdf'))return new Response('%PDF-1.7 signed',{headers:{'content-type':'application/pdf'}});
  assert.ok(url.startsWith('https://sign.zoho.in/api/v1/requests'));
  if(init?.method==='POST'){drafts++;assert.ok(init.body instanceof FormData);const file=init.body.get('file') as File;assert.equal(await file.text(),'%PDF-1.7 original');const data=JSON.parse(String(init.body.get('data')));assert.equal(data.requests.actions[0].recipient_email,'candidate@example.test');return Response.json({code:0,requests:{request_id:'123'}});}
  return Response.json({code:0,requests:{request_status:'completed'}});
 });try{
 assert.equal((await prepareSignature(client,org,offer.id)).status,'draft');assert.equal((await signatureStatus(client,org,offer.id)).status,'completed');assert.equal(Buffer.from(await signedPdf(client,org,offer.id)).toString(),'%PDF-1.7 signed');await prepareSignature(client,org,offer.id);assert.equal(drafts,1);
 await db.query('update recruitment_offers set letter_pdf_base64=$1 where id=$2',[Buffer.from('%PDF-1.7 revision').toString('base64'),offer.id]);await assert.rejects(signatureStatus(client,org,offer.id),/PDF changed/);
 }finally{signMock.mock.restore();}
 }finally{await db.close();for(const key of Object.keys(process.env))if(!(key in saved))delete process.env[key];Object.assign(process.env,saved);}
});
it('sends workflow attachments from the selected organization mailbox and blocks paused/cross-org mailboxes',async()=>{
 const db=await freshDb(),saved=process.env.MAIL_TOKEN_KEY;process.env.MAIL_TOKEN_KEY='test-only';try{
 for(const file of ['20261122000002_recruitment_mail','20261122000003_recruitment_email','20261129000010_recruitment_provider_connections'])await db.exec(readFileSync('supabase/migrations/'+file+'.sql','utf8').replace(/^grant .* to service_role;$/gm,''));
 await db.query('insert into organizations(id) values($1),($2)',[org,other]);
 const [box]=(await db.query<{id:string}>("insert into candidate_resume_mail_connections(organization_id,address,addresses,dc,active,can_send,refresh_token_enc) values($1,'hr@example.test',array['hr@example.test'],'in',true,true,$2) returning id",[org,encryptToken('company-refresh')])).rows;
 const client=pgliteSupabase(db);await assert.rejects(setCompanyMailbox(client,other,box.id),/no longer here/);await setCompanyMailbox(client,org,box.id);
 let sends=0;const transport=mock.method(ZohoMailService,'sendMessageWithGrant',async(_grant:Parameters<typeof ZohoMailService.sendMessageWithGrant>[0],input:Parameters<typeof ZohoMailService.sendMessageWithGrant>[1])=>{sends++;assert.equal(input.from,'hr@example.test');assert.equal(input.html,true);assert.equal(input.attachments?.[0].filename,'invite.ics');return{messageId:'sent',threadId:null};});try{
 await companyEmail(client,org,'candidate@example.test','Interview','<p>Invite</p>',[{filename:'invite.ics',content:Buffer.from('calendar')}]);assert.equal(sends,1);
 await db.query('update candidate_resume_mail_connections set active=false where id=$1',[box.id]);await assert.rejects(companyEmail(client,org,'candidate@example.test','Interview','Invite'),/Reconnect and resume/);assert.equal(sends,1);
 }finally{transport.mock.restore();}
 }finally{await db.close();if(saved===undefined)delete process.env.MAIL_TOKEN_KEY;else process.env.MAIL_TOKEN_KEY=saved;}
});
