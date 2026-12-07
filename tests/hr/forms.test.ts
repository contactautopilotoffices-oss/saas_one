import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { definition, newQuestion, validateAnswers, type Detail } from '../../backend/lib/hr-forms/schema';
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
  assert.deepEqual(Object.keys(await (await f.request(link)).json()).sort(), ['description','questions','title','version']);
  const submission = { version: 2, id: randomUUID(), answers: { [q.id]: ['Early','Late'], [note.id]: 'Review scheduling.' } };
  f.setUser(null);
  assert.equal((await f.request(link, { ...submission, answers: {} })).status, 400);
  const submits = await Promise.all([f.request(link, submission), f.request(link, submission)]);
  assert.ok(submits.every(r => r.status === 200));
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
