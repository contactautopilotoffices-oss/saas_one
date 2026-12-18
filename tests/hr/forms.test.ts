import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import ExcelJS from 'exceljs';
import type { JsonCaller } from '../../backend/lib/candidates/models';
import { addImportedQuestions, answerBody, definition, followUpKey, MAX_PASTE_LENGTH, MAX_QUESTIONS, newQuestion, publicQuestions, scoreOf, validateAnswers, type Detail, type ManagedForm } from '../../backend/lib/hr-forms/schema';
import { exportName, responsesWorkbook, uploadToSheets } from '../../backend/lib/hr-forms/export';
import { applyEdits, editReport, reportData } from '../../backend/lib/hr-forms/report';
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
  assert.deepEqual(Object.keys(await (await f.request(link)).json()).sort(), ['description','questions','settings','title','version','welcome_message']);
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

test('quiz answers stay on the server, scores are exact, and typed emails are required when collected', () => {
  const pick = { ...newQuestion(), label: 'Capital?', kind: 'choice' as const, options: ['Delhi','Mumbai'], points: 2, correct: ['Delhi'] };
  const many = { ...newQuestion(), label: 'Even?', kind: 'checkbox' as const, options: ['2','3','4'], points: 3, correct: ['2','4'] };
  const typed = { ...newQuestion(), label: 'Colour of sky?', points: 1, correct: ['Blue'] };
  const qs = [pick, many, typed];
  assert.deepEqual(scoreOf(qs, { [pick.id]: 'Delhi', [many.id]: ['4','2'], [typed.id]: ' blue ' }), { score: 6, total: 6 });
  assert.deepEqual(scoreOf(qs, { [pick.id]: 'Mumbai', [many.id]: ['2'] }), { score: 0, total: 6 });
  assert.equal(scoreOf([{ ...pick, points: 0 }], {}), null);
  assert.ok(publicQuestions(qs).every(q => !('correct' in q)));
  const form = (questions: unknown[]) => definition.safeParse({ title: 'Quiz', description: '', questions, settings: { quiz: true } }).success;
  assert.equal(form(qs), true);
  assert.equal(form([{ ...pick, correct: ['Chennai'] }]), false);
  assert.equal(form([{ ...pick, correct: ['Delhi','Mumbai'] }]), false);
  assert.equal(form([{ ...newQuestion(), label: 'Story', kind: 'paragraph', correct: ['x'] }]), false);
  assert.equal(definition.safeParse({ title: 'Quiz', description: '', questions: qs, settings: { quiz: 'yes' } }).success, false);
  const settings = { collectEmail: 'input' as const };
  assert.throws(() => validateAnswers([typed], { [typed.id]: 'Blue' }, settings), /email/);
  assert.throws(() => validateAnswers([typed], { email: 'not-an-email' }, settings), /email/);
  assert.equal(validateAnswers([typed], { email: ' hr@example.com ' }, settings).email, 'hr@example.com');
  assert.throws(() => validateAnswers([typed], { email: 'hr@example.com' }), /unknown question/);
});

test('report edits change only the sections they name, and a selected part cannot leak into others', async () => {
  const sections = [{ id: 'a', title: 'Summary', body: 'Long.' }, { id: 'b', title: 'Themes', body: 'Pay.' }];
  assert.deepEqual(applyEdits(sections, [{ op: 'replace', id: 'a', title: 'Summary', body: 'Short.' }]), [{ id: 'a', title: 'Summary', body: 'Short.' }, sections[1]]);
  assert.deepEqual(applyEdits(sections, [{ op: 'add', after: 'a', title: 'Managers', body: 'Few.' }], null, () => 'c').map(s => s.id), ['a', 'c', 'b']);
  assert.deepEqual(applyEdits(sections, [{ op: 'remove', id: 'b' }]).map(s => s.id), ['a']);
  assert.throws(() => applyEdits(sections, [{ op: 'replace', id: 'b', title: 'Themes', body: 'x' }], 'a'), /did not select/);
  assert.throws(() => applyEdits(sections, [{ op: 'remove', id: 'a' }], 'a'), /did not select/);
  assert.throws(() => applyEdits(sections, [{ op: 'replace', id: 'zzz', title: 'x', body: 'x' }]), /missing/);
  assert.throws(() => applyEdits([sections[0]], [{ op: 'remove', id: 'a' }]), /empty/);
  const data = reportData('Form', [], [], []);
  const leak: JsonCaller = async () => ({ model: 'test', text: JSON.stringify({ reply: 'x', edits: [{ op: 'replace', id: 'b', after: '', title: 'Themes', body: 'changed' }] }) });
  const strict: JsonCaller = async req => { const out = await leak(req); return req.accept?.(out.text) === false ? Promise.reject(Error('rejected')) : out; };
  await assert.rejects(editReport(sections, 'shorter', 'a', data, strict));
  const edited = await editReport(sections, 'shorter', null, data, leak);
  assert.equal(edited.sections[0], sections[0]);
  assert.equal(edited.sections[1].body, 'changed');
});

test('exports neutralise formulas, include follow-ups, emails and scores, and upload to Google Sheets as a sheet', async () => {
  const q = { ...newQuestion(), label: 'Idea', followUp: true, followUpPrompt: 'Why?', points: 1, correct: ['Yes'] };
  const form = { id: randomUUID(), title: 'Ideas / 2026', description: '', questions: [q], settings: { collectEmail: 'input' as const, quiz: true },
    version: 1, status: 'open' as const, response_count: 1, updated_at: '', share_token: '', overview: null } as unknown as ManagedForm;
  const responses = [{ number: 1, submitted_at: '2026-12-09T10:00:00Z', questions: [q], answers: { [q.id]: '=HYPERLINK("x")', [followUpKey(q.id)]: 'Because', email: 'a@b.co' } }];
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(await responsesWorkbook(form, responses) as unknown as ArrayBuffer);
  const rows = book.getWorksheet('Responses')!.getSheetValues().slice(1) as unknown[][];
  assert.deepEqual(rows[0].slice(1), ['Response', 'Submitted at', 'Email', 'Score', 'Out of', 'Idea', 'Idea (follow-up: Why?)']);
  assert.deepEqual(rows[1].slice(3), ['a@b.co', 0, 1, '\'=HYPERLINK("x")', 'Because']);
  assert.equal(exportName(form.title), 'Ideas  2026 responses');
  let sent: RequestInit | undefined;
  const url = await uploadToSheets({ Authorization: 'Bearer t' }, 'Ideas', Buffer.from('xlsx'), async (_u, init) => {
    sent = init; return Response.json({ id: 'sheet123', webViewLink: 'https://docs.google.com/spreadsheets/d/sheet123/edit' });
  });
  assert.equal(url, 'https://docs.google.com/spreadsheets/d/sheet123/edit');
  assert.match(String(Buffer.from(sent!.body as Buffer)), /application\/vnd\.google-apps\.spreadsheet/);
  await assert.rejects(uploadToSheets({}, 'x', Buffer.from(''), async () => new Response('no', { status: 403 })), /Google Sheets/);
});

test('HR writes, edits a part of, regenerates and exports reports; people filling a quiz see scores but never answers', async t => {
  const f = await formsFixture();
  t.after(() => f.db.close());
  const api = '/api/hr/forms?orgId=' + f.org;
  const id = randomUUID();
  const q = { ...newQuestion(), label: 'Capital?', kind: 'choice' as const, required: true, options: ['Delhi','Mumbai'], points: 1, correct: ['Delhi'] };
  const form = { title: 'Quiz', description: '', questions: [q], settings: { quiz: true, showSummary: true } };
  assert.equal((await f.request(api, { action: 'create', id, form })).status, 200);
  assert.equal((await f.request(api, { action: 'save', id, version: 1, status: 'open', form })).status, 200);
  const detail: Detail = await (await f.request(api + '&id=' + id)).json();
  const link = '/api/public/hr-forms/' + detail.form.share_token;
  f.setUser(null);
  const shown = await (await f.request(link)).json();
  assert.equal('correct' in shown.questions[0], false);
  assert.equal(shown.settings.quiz, true);
  const sent = await (await f.request(link, { id: randomUUID(), version: 2, answers: { [q.id]: 'Delhi' } })).json();
  assert.deepEqual(sent.score, { score: 1, total: 1 });
  assert.deepEqual(sent.summary[0].counts, { Delhi: 1 });
  assert.equal('correct' in sent.summary[0].question, false);
  f.setUser(f.hr);
  const xlsx = await f.request(api + '&id=' + id + '&export=xlsx');
  assert.equal(xlsx.status, 200);
  assert.match(xlsx.headers.get('content-disposition') ?? '', /Quiz responses\.xlsx/);
  const reportId = randomUUID();
  const made = await (await f.request(api, { action: 'report', id, reportId, prompt: '' })).json();
  assert.equal(made.report.title, 'Report: (general report)');
  assert.equal((await f.request(api, { action: 'report', id, reportId, prompt: '' })).status, 503);
  const [summary, themes] = made.report.sections;
  const edited = await (await f.request(api, { action: 'reportEdit', id, reportId, version: 1, request: 'two lines', target: summary.id })).json();
  assert.equal(edited.report.version, 2);
  assert.deepEqual(edited.report.sections[1], themes);
  assert.equal(edited.report.sections[0].body, 'Shorter: two lines');
  assert.equal(edited.report.chat.at(-1).text, 'Updated one part.');
  assert.equal((await f.request(api, { action: 'reportEdit', id, reportId, version: 1, request: 'again', target: null })).status, 409);
  f.replyToReports(() => JSON.stringify({ reply: 'x', edits: [{ op: 'replace', id: themes.id, after: '', title: 'Themes', body: 'leak' }] }));
  assert.equal((await f.request(api, { action: 'reportEdit', id, reportId, version: 2, request: 'summary only', target: summary.id })).status, 503);
  f.replyToReports(null);
  const again = await (await f.request(api, { action: 'reportRegenerate', id, reportId, version: 2 })).json();
  assert.equal(again.report.version, 3);
  assert.notEqual(again.report.sections[0].id, summary.id);
  assert.equal((await (await f.request(api, { action: 'reports', id })).json()).reports.length, 1);
  assert.equal((await f.request('/api/hr/forms?orgId=' + f.otherOrg, { action: 'reports', id })).status, 404);
  assert.equal((await f.request(api, { action: 'reportDelete', id, reportId })).status, 200);
  assert.equal((await (await f.request(api, { action: 'reports', id })).json()).reports.length, 0);
});
