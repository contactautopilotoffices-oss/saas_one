import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_OUTREACH, toOutreachSettings } from '../../backend/lib/candidates/outreach-settings';
import { workflowEmail } from '../../backend/lib/candidates/workflow-email';

test('custom email copy retains personal links and escapes candidate data', () => {
  const settings = toOutreachSettings({ ...DEFAULT_OUTREACH, templates: DEFAULT_OUTREACH.templates.map(t => t.id === 'email_panel_invite'
    ? { ...t, subject: 'Interview for {{role}}', body: 'Please review {{candidate_name}}.', buttonLabel: 'Join interview' } : t) });
  const link = 'https://app.test/join';
  const card = 'https://app.test/scorecard';
  const mail = workflowEmail(settings, 'panel_invite', '', `<a href="${link}">Join</a><a href="${card}">Submit scorecard</a>`,
    { url: link, label: 'Open' }, { role: 'Engineer', candidate_name: 'Sam <HR>' });
  assert.equal(mail.subject, 'Interview for Engineer');
  assert.match(mail.html, /Please review Sam &lt;HR&gt;/);
  assert.match(mail.html, />Join interview<\/a>/);
  for (const url of [link, card]) assert.equal(mail.html.split(url).length - 1, 3);
  assert.throws(() => workflowEmail(settings, 'panel_invite', '', '', { url: 'javascript:alert(0)', label: 'Open' },
    { role: 'Engineer', candidate_name: 'Sam' }), /valid recruitment email destination/);
});

test('updates older built-in email copy while preserving the HR team’s changes', () => {
  const settings = toOutreachSettings({ ...DEFAULT_OUTREACH, templates: DEFAULT_OUTREACH.templates.map(t => t.id === 'email_screening'
    ? { ...t, subject: 'Personalized screening invitation', body: 'Hello {{first_name}}, please complete the screening questions for {{role}}: {{screening_link}}' } : t) });
  const screening = settings.templates.find(t => t.id === 'email_screening')!;
  assert.equal(screening.subject, 'Personalized screening invitation');
  assert.match(screening.body, /Thank you for your interest/);
});
