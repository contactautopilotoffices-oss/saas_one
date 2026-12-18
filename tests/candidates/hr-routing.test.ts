import { reportWhatsAppParams, defaultWhatsApp, defaultEmail, emailSchema, renderEmail, updateTemplate, whatsappPreview, whatsappParams, whatsappSchema } from '../../backend/lib/candidates/leadership-template';
import { leadershipEmail, reportCopy } from '../../backend/lib/candidates/leadership-email';
import { reviewReturnPath } from '../../frontend/lib/auth/review-redirect';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { leaders, permits, departmentKey } from '../../backend/lib/candidates/hr-routing';
import { reportReady, leadershipCopy } from '../../backend/lib/candidates/leadership-copy';
import type { OrgPerson } from '../../backend/lib/candidates/org-workflow';

test('position HOD and their manager, with active replacement recipients only', () => {
  const team = [
    { id: 'a', user_id: 'one', name: 'Deepti', manager_id: 'b', login_active: true },
    { id: 'b', user_id: 'two', name: 'Shrihari', login_active: true },
    { id: 'c', user_id: 'three', login_active: false },
  ] as OrgPerson[];
  assert.equal(departmentKey(' Operations '), 'operations');
  assert.deepEqual(
    leaders(team, 'one', []).map((p) => p.id),
    ['one', 'two'],
  );
  assert.deepEqual(
    leaders(team, 'one', ['two', 'two', 'three', 'unknown']).map((p) => p.id),
    ['two'],
  );
  assert.deepEqual(leaders(team, null, []), []);
  const rules = { routes: {}, muted: { one: ['leadership'] } };
  assert.equal(permits(rules, 'one', 'leadership'), false);
  assert.equal(permits(rules, 'two', 'leadership'), true);
  assert.equal(permits(rules, 'one', 'approval_response'), true);
});
test('leadership report requires AI and the panel scorecards', () => {
  assert.equal(reportReady([], {}), false);
  assert.equal(reportReady([true], null), false);
  assert.equal(reportReady([true, false], {}), false);
  assert.equal(reportReady([true, true], {}), true);
  const copy = leadershipCopy(
    'Rescheduled',
    'Riya',
    'Manager',
    'Operations',
    'L2',
    '2026-12-20T11:30',
    'Neha',
    'online',
  );
  const url = 'https://example.org/interview-brief/1';
  const preview = whatsappPreview(whatsappParams(copy, 'Asha', defaultWhatsApp));
  assert.ok(preview.endsWith('*Interviewer:* Neha\n\nSign in below to view the interview details, candidate CV and job description.\n\nAutopilot Offices Recruitment Team'));
  const params = whatsappParams(copy, ' Asha ', 'Review {{candidate}}.\n{{interviewer}}', 'Rescheduled');
  assert.deepEqual(params, ['Asha','rescheduled','Riya','Manager (Operations)','L2 - Video interview','Sun, 20 Dec 2026 at 11:30 am (IST)','Neha','Review Riya. Neha']);
  assert.ok(whatsappPreview(params).startsWith('Hello Asha,\n\nA candidate interview has been rescheduled'));
  assert.ok(whatsappPreview(params).includes('*Candidate name:* Riya\n*Position and department:* Manager (Operations)'));
  assert.equal(whatsappParams(copy,'Asha','Use {{interview_link}}').at(-1),'Use the View Interview Details button');
  assert.equal(whatsappSchema.safeParse('{{interview_link}} {{interview_link}}').success,false);
  assert.equal(renderEmail(copy,{...defaultEmail,body:'{{date}} {{time}} {{interview_link}}'},url).body,'Sun, 20 Dec 2026 11:30 am (IST) '+url);
  assert.equal(updateTemplate.match(/{{\d+}}/g)?.length, params.length);
  assert.equal(emailSchema.safeParse({...defaultEmail, subject:'Invalid\nSubject'}).success,false);
  assert.equal(emailSchema.safeParse({...defaultEmail, body:'{{unknown}}'}).success,false);
  assert.equal(renderEmail(copy,{...defaultEmail,body:'{{candidate}} {{round}} {{department}} {{interviewer}}'}).body,'Riya L2 Operations Neha');
  const scheduled = leadershipEmail('Company', copy, url);
  assert.match(scheduled, /11:30.*Neha/);
  assert.match(scheduled, /View Interview Details/);
  assert.throws(() => leadershipEmail('Company', copy, 'javascript:alert(1)'));
  const report = leadershipEmail(
    'Company',
    reportCopy(
      'Report',
      'Operations',
      'L2',
      [
        { panel_name: 'Neha', overall: 4, recommendation: 'proceed' },
        { panel_name: 'Riya', overall: 3, recommendation: 'hold' },
      ],
      '<tag>',
    ),
    url,
  );
  assert.match(report, /3.5\/5.*Proceed.*Hold/);
  assert.match(report, /&lt;tag&gt;/);
  assert.match(report, /View Interview Report/);
  assert.equal(report.split(url).length, 2);
  assert.match(copy.title, /rescheduled.*Riya/);
  assert.match(copy.details, /Operations.*L2.*11:30.*Neha/);
});

test('signed-out interview recipients return only to an internal brief', () => {
  const path = '/interview-brief/41e4f080-ce22-4a02-a092-1a0a8c5ef3b7';
  assert.equal(reviewReturnPath(path), path);
  assert.equal(reviewReturnPath('//example.com' + path), null);
  assert.equal(reviewReturnPath(path + '/../admin'), null);
});

test('report WhatsApp keeps the button ID and handles missing or long remarks', () => {
  const params = (comments: string | null) => reportWhatsAppParams('Asha', 'Riya', 'Manager', 'Operations', 'L1',
    [{panel_name: 'Neha', overall: 4, recommendation: 'proceed', comments}], 'interview-id');
  assert.deepEqual(params(null), ['Asha','Riya','Manager (Operations)','L1','Neha - 4/5 - Proceed',
    'No additional remarks provided.', 'interview-id']);
  assert.equal(params('Clear\ncommunication')[5], 'Clear communication');
  assert.ok(params('x'.repeat(1500)).slice(0,6).join('').length <= 720);
});
