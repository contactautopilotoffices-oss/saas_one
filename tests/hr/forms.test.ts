import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { addImportedQuestions, answerBody, definition, followUpKey, MAX_PASTE_LENGTH, MAX_QUESTIONS, newQuestion, validateAnswers, type Detail } from '../../backend/lib/hr-forms/schema';
import { analyseForm } from '../../backend/lib/hr-forms/overview';
import { formsFixture } from './forms-fixture';

test('custom questions validate required fields, choices, dates and scale boundaries', () => {
  const questions = (['short','paragraph','choice','checkbox','dropdown','date','scale'] as const).map(kind =>
    ({ ...newQuestion(), label: kind, kind, required: true, options: ['One','Two'] }));
  const [short, long, choice, checks, dropdown, date, scale] = questions;
  const valid = { [short.id]: ' hello ', [long.id]: 'long', [choice.id]: 'One', [checks.id]: ['One','Two'], [dropdown.id]: 'Two', [date.id]: '2028-02-29', [scale.id]: '5' };
  assert.equal(validateAnswers(questions, valid)[short.id], 'hello');
  for (const invalid of [{ [short.id]: ' ' }, { [long.id]: 'a'.repeat(4001) }, { [choice.id]: 'unknown' }, { [checks.id]: ['One','One'] },
    { [dropdown.id]: ['Two'] }, { [date.id]: '2027-02-29' }, { [scale.id]: '6' }, { [randomUUID()]: 'unknown question' }]) {
    assert.throws(() => validateAnswers(questions, { ...valid, ...invalid }));
  }
  assert.deepEqual(validateAnswers([{ ...checks, required: false }], { [checks.id]: [] }), {});
  for (const qs of [[], [short, short], [{ ...choice, options: [' A','A'] }]]) {
    assert.equal(definition.safeParse({ title: 'Test', description: '', questions: qs }).success, false);
  }
});

test('follow-up text boxes are optional, need a prompt, and are kept beside the answer', () => {
  const ask = { ...newQuestion(), label: 'Department', kind: 'choice' as const, required: true, options: ['Ops','Tech'],
    followUp: true, followUpPrompt: 'What are your suggestions on this?' };
  const plain = { ...newQuestion(), label: 'Name' };
  const form = (qs: unknown[]) => definition.safeParse({ title: 'Test', description: '', questions: qs }).success;
  assert.equal(form([ask, plain]), true);
  assert.equal(form([{ ...ask, followUpPrompt: ' ' }]), false);
  assert.equal(form([{ ...ask, followUp: false, followUpPrompt: '' }]), true);
  const note = followUpKey(ask.id);
  assert.deepEqual(validateAnswers([ask, plain], { [ask.id]: 'Ops', [note]: ' more desks ' }), { [ask.id]: 'Ops', [note]: 'more desks' });
  assert.deepEqual(validateAnswers([ask], { [ask.id]: 'Ops', [note]: '  ' }), { [ask.id]: 'Ops' });
  assert.throws(() => validateAnswers([ask], { [ask.id]: 'Ops', [note]: 'a'.repeat(501) }));
  assert.throws(() => validateAnswers([ask, plain], { [ask.id]: 'Ops', [followUpKey(plain.id)]: 'not offered' }));
  assert.throws(() => validateAnswers([ask], { [note]: 'note alone does not answer a required question' }));
  assert.equal(answerBody.safeParse({ [ask.id]: 'Ops', [note]: 'x' }).success, true);
  assert.equal(answerBody.safeParse({ [ask.id + ':other']: 'x' }).success, false);
});

test('HR can lower the character limit of text answers and follow-up boxes, never raise it', () => {
  const short = { ...newQuestion(), label: 'Idea', maxLength: 10, followUp: true, followUpPrompt: 'Why?', followUpMax: 5 };
  const long = { ...newQuestion(), label: 'Story', kind: 'paragraph' as const };
  const form = (qs: unknown[]) => definition.safeParse({ title: 'Test', description: '', questions: qs }).success;
  assert.equal(form([short, long]), true);
  assert.equal(form([{ ...short, maxLength: 501 }]), false);
  assert.equal(form([{ ...long, maxLength: 4000 }]), true);
  assert.equal(form([{ ...long, maxLength: 4001 }]), false);
  assert.equal(form([{ ...short, kind: 'date', maxLength: 10 }]), false);
  assert.equal(form([{ ...short, followUpMax: 501 }]), false);
  assert.equal(form([{ ...short, maxLength: 0 }]), false);
  assert.equal(validateAnswers([short], { [short.id]: 'a'.repeat(10), [followUpKey(short.id)]: 'b'.repeat(5) })[short.id], 'a'.repeat(10));
  assert.throws(() => validateAnswers([short], { [short.id]: 'a'.repeat(11) }));
  assert.throws(() => validateAnswers([short], { [followUpKey(short.id)]: 'b'.repeat(6) }));
  assert.equal(validateAnswers([long], { [long.id]: 'a'.repeat(4000) })[long.id].length, 4000);
  assert.throws(() => validateAnswers([long], { [long.id]: 'a'.repeat(4001) }));
});

test('pasted questions are scoped to HR, validated, editable, and saved only through the editor', async t => {
  const text = 'Which sites? pick all: Mumbai, Delhi';
  const question = { label: 'Which sites?', kind: 'checkbox', required: false, options: ['Mumbai','Delhi'],
    scaleMax: 5, lowLabel: '', highLabel: '' };
  const result = { title: 'Work sites', description: '', welcome_message: '', thank_you_message: '', questions: [question] };
  let calls = 0;
  const f = await formsFixture(async req => {
    calls++;
    assert.deepEqual(Object.keys(JSON.parse(req.user)), ['text']);
    assert.equal(req.accept!(JSON.stringify(result)), true);
    assert.equal(req.accept!(JSON.stringify({ ...result, thank_you_message: 'a'.repeat(3001) })), false);
    assert.equal(req.accept!(JSON.stringify({ ...result, questions: [{ ...question, options: ['Repeated','Repeated'] }] })), false);
    assert.equal(req.accept!('invalid JSON'), false);
    const pasted = JSON.parse(req.user).text;
    return { model: 'test', text: JSON.stringify(pasted === text ? result : { ...result, questions: [],
      thank_you_message: pasted === 'Confirmation Message: Thanks!' ? 'Thanks!' : '' }) };
  });
  t.after(() => f.db.close());
  const api = '/api/hr/forms?orgId=' + f.org;
  const id = randomUUID();
  const seed = { title: 'Untitled form', description: '', questions: [{ ...newQuestion(), label: 'Untitled question' }] };
  await f.request(api, { id, action: 'create', form: seed });
  const body = { action: 'importQuestions', id, text };
  f.setUser(null); assert.equal((await f.request(api, body)).status, 401);
  f.setUser(f.tenant); assert.equal((await f.request(api, body)).status, 403);
  f.setUser(f.hr); assert.equal((await f.request('/api/hr/forms?orgId=' + f.otherOrg, body)).status, 404);
  for (const input of ['   ', 'a'.repeat(MAX_PASTE_LENGTH + 1)]) assert.equal((await f.request(api, { ...body, text: input })).status, 400);
  assert.equal(calls, 0);
  assert.equal((await f.request(api, { ...body, text: 'Good morning' })).status, 422);
  const response = await f.request(api, body);
  assert.equal(response.status, 200);
  const imported = definition.parse(await response.json());
  const saved = (await f.request(api + '&id=' + id).then(r => r.json()) as Detail).form;
  assert.deepEqual(saved.questions, seed.questions);
  const messages = await f.request(api, { ...body, text: 'Confirmation Message: Thanks!' });
  assert.equal(messages.status, 200);
  const messageDraft = addImportedQuestions(saved, await messages.json());
  assert.equal(messageDraft.thank_you_message, 'Thanks!');
  assert.deepEqual(messageDraft.questions, seed.questions);
  assert.equal(messageDraft.title, seed.title);
  const draft = addImportedQuestions(saved, imported);
  assert.equal(draft.title, 'Work sites');
  assert.deepEqual(draft.questions, imported.questions);
  assert.notEqual(draft.questions[0].id, saved.questions[0].id);
  const existing = { ...saved, title: 'Existing title', description: 'Keep this description', status: 'open' as const, response_count: 1 };
  const appended = addImportedQuestions(existing, imported);
  assert.deepEqual(appended.questions, [...existing.questions, ...imported.questions]);
  assert.equal(appended.title, existing.title); assert.equal(appended.description, existing.description);
  assert.throws(() => addImportedQuestions({ ...existing, questions: Array(MAX_QUESTIONS).fill(saved.questions[0]) }, imported), /room for 0/);
});

test('overview ties model references to stored excerpts and sends exact distributions', async () => {
  const q = { ...newQuestion(), label: 'Your feedback' };
  const data = await analyseForm('January', 9, [{ question: { ...q, kind: 'choice' }, answered: 8, counts: { Yes: 6, No: 2 } }],
    [{ number: 8, submitted_at: '', questions: [q], answers: { [q.id]: 'Change scheduling. Call 9876543210 or me@example.test.' } }],
    async req => {
      const input = JSON.parse(req.user);
      assert.equal(input.responses, 9); assert.deepEqual(input.distributions[0].counts, { Yes: 6, No: 2 });
      assert.doesNotMatch(req.user, /9876543210|me@example/);
      const answer = (source: number) => JSON.stringify({ summary: 'Feedback on schedules.', themes: [{ title: 'Scheduling', sources: [source] }] });
      assert.equal(req.accept!(answer(2)), false);
      assert.equal(req.accept!(answer(1)), true);
      return { model: 'test', text: answer(1) };
    });
  assert.equal(data.sampled, 1); assert.equal(data.themes[0].sources[0].number, 8);
  assert.match(data.themes[0].sources[0].text, /Change scheduling/);
  assert.deepEqual((await analyseForm('Blank', 1, [], [], async () => assert.fail('No model input'))).themes, []);
});

test('published forms collect isolated, retry-safe responses and keep historical questions and saved analysis', async t => {
  const f = await formsFixture();
  t.after(() => f.db.close());
  const api = '/api/hr/forms?orgId=' + f.org;
  const other = '/api/hr/forms?orgId=' + f.otherOrg;
  const id = randomUUID();
  const q = { ...newQuestion(), label: 'Which shifts?', kind: 'checkbox' as const, required: true, options: ['Early','Late'] };
  const note = { ...newQuestion(), label: 'Any comments?' };
  const form = { title: 'Shift preferences', description: '', questions: [q, note] };
  const detail = async (): Promise<Detail> => (await f.request(api + '&id=' + id)).json();
  const save = (version: number, status: string, content = form) => ({ action: 'save', id, version, status, form: content });
  const create = { action: 'create', id, form };
  f.setUser(null); assert.equal((await f.request(api)).status, 401);
  f.setUser(f.tenant); assert.equal((await f.request(api, create)).status, 403);
  f.setUser(f.hr); assert.equal((await f.request(api, create)).status, 200);
  assert.equal((await f.request(api, create)).status, 200);
  assert.equal((await f.request(api).then(r => r.json())).total, 1);
  assert.equal((await f.request(other + '&id=' + id)).status, 404);
  assert.equal((await f.request(other, save(1,'open'))).status, 409);
  const link = '/api/public/hr-forms/' + (await detail()).form.share_token;
  assert.equal((await f.request(link)).status, 404);
  assert.equal((await f.request(api, save(1,'open'))).status, 200);
  assert.equal((await f.request(api, save(1,'open'))).status, 409);
  assert.deepEqual(Object.keys(await (await f.request(link)).json()).sort(), ['description','questions','title','version','welcome_message']);
  const submission = { version: 2, id: randomUUID(), answers: { [q.id]: ['Early','Late'], [note.id]: 'Review scheduling.' } };
  f.setUser(null);
  assert.equal((await f.request(link, { ...submission, answers: {} })).status, 400);
  const submits = await Promise.all([f.request(link, submission), f.request(link, submission)]);
  assert.ok(submits.every(r => r.status === 200));
  assert.deepEqual(await submits[0].json(), { received: true, thank_you_message: '' });
  f.setUser(f.hr);
  assert.equal((await f.request(api, { ...create, id: randomUUID() })).status, 200);
  const info = await detail();
  assert.equal(info.form.response_count, 1); assert.equal(info.responses.length, 1);
  assert.deepEqual(info.breakdowns[0].counts, { Early: 1, Late: 1 }); assert.equal(info.breakdowns[0].answered, 1);
  assert.equal((await f.request(api, { action: 'analyse', id })).status, 200);
  assert.equal((await detail()).form.overview?.themes[0].sources[0].text, 'Review scheduling.');
  f.failModel(true);
  assert.equal((await f.request(api, { action: 'analyse', id })).status, 503);
  assert.equal((await detail()).form.overview?.through, 1);
  const edited = { ...form, questions: [{ ...q, label: 'Preferred shift?' }] };
  assert.equal((await f.request(api, save(2,'open',edited))).status, 200);
  assert.equal((await f.request(link, { ...submission, id: randomUUID() })).status, 409);
  assert.equal((await f.request(link, { version: 3, id: randomUUID(), answers: { [q.id]: ['Late'] } })).status, 200);
  const after = await detail();
  assert.equal(after.form.response_count, 2); assert.equal(after.breakdowns.length, 2);
  assert.equal(after.responses[1].questions[0].label, 'Which shifts?');
  assert.equal((await f.request(api, save(3,'closed',edited))).status, 200);
  assert.equal((await f.request(link)).status, 404);
  assert.equal((await f.request(link, submission)).status, 200);
  assert.equal((await f.request(link, { ...submission, id: randomUUID() })).status, 404);
  assert.equal((await f.request(api, save(4,'open',edited))).status, 200);
  assert.equal((await f.request(link)).status, 200);
  const rows = await f.request(api).then(r => r.json());
  assert.deepEqual(rows.forms.map((x: {response_count:number}) => x.response_count).sort(), [0,2]);
  await f.db.exec("insert into task_manager_ai_models values ('hr_answer'),('hr_form_overview')");
  await assert.rejects(f.db.exec("insert into task_manager_ai_models values ('unknown')"));
  for (const role of ['anon','authenticated']) {
    await f.db.exec('set role ' + role);
    await assert.rejects(f.db.exec('select * from hr_forms'), /permission denied/);
    await assert.rejects(f.db.exec('select * from hr_form_responses'), /permission denied/);
    await assert.rejects(f.db.query('select hr_form_counts($1,9)', [id]), /permission denied/);
    await f.db.exec('reset role');
  }
});
