import assert from 'node:assert/strict';
import {it} from 'node:test';
import {DEFAULT_TEMPLATES} from '../../backend/lib/candidates/outreach-settings';
it('keeps the rescheduled campaign on v1 with four ordered variables and no round',()=>{
 const t=DEFAULT_TEMPLATES.find(t=>t.id==='wa_interview_rescheduled')!;
 assert.equal(t.campaign,'hr_candidate_interview_rescheduled_v1');
 assert.deepEqual(t.params,['first_name','role','interview_time','interview_page']);
 assert.doesNotMatch(t.body,/round|stage/i);
});
it('uses interview reminder v2 without a round and keeps the time, guidelines and confirmation link',()=>{
 const t=DEFAULT_TEMPLATES.find(t=>t.id==='wa_interview_reminder')!;
 assert.equal(t.campaign,'hr_candidate_interview_reminder_v2');
 assert.deepEqual(t.params,['first_name','interview_time','guidelines','interview_page']);
 assert.doesNotMatch(t.body,/round|stage/i);
 assert.deepEqual([...new Set([...t.body.matchAll(/\{\{(\w+)\}\}/g)].map(m=>m[1]))],t.params);
});
it('keeps offer reminder v1 with the existing four variables and clear response instructions',()=>{
 const t=DEFAULT_TEMPLATES.find(t=>t.id==='wa_offer_reminder')!;
 assert.equal(t.campaign,'hr_candidate_offer_reminder_v1');
 assert.deepEqual(t.params,['first_name','role','company','loi_link']);
 assert.match(t.body,/salary details/);assert.match(t.body,/acceptance or decline/);assert.match(t.body,/recruitment team/);
 assert.deepEqual([...new Set([...t.body.matchAll(/\{\{(\w+)\}\}/g)].map(m=>m[1]))],t.params);
});
it('keeps the cancellation campaign on v1 with two ordered variables and no round',()=>{
 const t=DEFAULT_TEMPLATES.find(t=>t.id==='wa_interview_cancelled')!;
 assert.equal(t.campaign,'hr_candidate_interview_cancelled_v1');
 assert.deepEqual(t.params,['first_name','role']);
 assert.doesNotMatch(t.body,/round|stage/i);
 assert.deepEqual([...t.body.matchAll(/\{\{(\w+)\}\}/g)].map(m=>m[1]),t.params);
});
