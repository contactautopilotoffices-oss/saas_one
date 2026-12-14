import { z } from 'zod';
import { requireCandidateAccess, rateLimited } from '../../candidates/_lib/auth';
import { definition, MAX_PASTE_LENGTH, PAGE_SIZE, type Breakdown, type ChatTurn, type ManagedForm, type Report } from '@/backend/lib/hr-forms/schema';
import { allResponses, exportName, responsesWorkbook, uploadToSheets } from '@/backend/lib/hr-forms/export';
import { editReport, reportData, REQUEST_MAX, writeReport } from '@/backend/lib/hr-forms/report';
import { providerGrant } from '@/backend/lib/candidates/provider-connections';
import { CandidateActionError } from '@/backend/lib/candidates/errors';
import { importQuestions } from '@/backend/lib/hr-forms/import-questions';
import { analyseForm } from '@/backend/lib/hr-forms/overview';

export const maxDuration = 60;

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } });
const fail = (error: string, status: number) => json({ error }, status);
const columns = 'id,title,status,response_count,updated_at';
const detailColumns = columns + ',description,welcome_message,thank_you_message,questions,version,share_token,overview,settings';
const reportColumns = 'id,title,prompt,sections,chat,through,version,updated_at';
const changes = z.discriminatedUnion('action', [
  z.object({ action: z.literal('create'), id: z.uuid(), form: definition }),
  z.object({ action: z.literal('save'), id: z.uuid(), version: z.number().int().positive(), status: z.enum(['draft','open','closed']), form: definition }),
  z.object({ action: z.literal('analyse'), id: z.uuid() }),
  z.object({ action: z.literal('sheets'), id: z.uuid() }),
  z.object({ action: z.literal('reports'), id: z.uuid() }),
  z.object({ action: z.literal('report'), id: z.uuid(), reportId: z.uuid(), prompt: z.string().trim().max(REQUEST_MAX) }),
  z.object({ action: z.literal('reportEdit'), id: z.uuid(), reportId: z.uuid(), version: z.number().int().positive(),
    request: z.string().trim().min(1, 'Type what to change.').max(REQUEST_MAX), target: z.uuid().nullable() }),
  z.object({ action: z.literal('reportRegenerate'), id: z.uuid(), reportId: z.uuid(), version: z.number().int().positive() }),
  z.object({ action: z.literal('reportDelete'), id: z.uuid(), reportId: z.uuid() }),
  z.object({ action: z.literal('importQuestions'), id: z.uuid(), text: z.string().trim().min(1, 'Paste your questions first.')
    .max(MAX_PASTE_LENGTH, 'Paste up to 16,000 characters at a time.') }),
]);

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const auth = await requireCandidateAccess(params.get('orgId'), 'candidate_data');
  if (auth.error) return auth.error;
  const table = auth.admin.from('hr_forms');
  const id = params.get('id');
  if (!id) {
    const forms = await table.select(columns, { count: 'exact' }).eq('organization_id', auth.orgId).order('updated_at', { ascending: false })
      .order('id').range(...pageRange(params.get('page')));
    if (forms.error) return fail('Could not load forms.', 503);
    return json({ forms: forms.data, total: forms.count });
  }
  if (!z.uuid().safeParse(id).success) return fail('Unknown form.', 404);
  const record = await table.select(detailColumns).eq('id', id).eq('organization_id', auth.orgId).maybeSingle();
  if (record.error) return fail('Could not load the form.', 503);
  if (!record.data) return fail('Unknown form.', 404);
  const form = record.data as unknown as ManagedForm;
  if (params.get('export') === 'xlsx') {
    try {
      const file = await responsesWorkbook(form, await allResponses(auth.admin, form));
      return new Response(new Uint8Array(file), { headers: { 'Cache-Control': 'private, no-store',
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="${exportName(form.title)}.xlsx"` } });
    } catch { return fail('Could not build the Excel file. Try again.', 503); }
  }
  const [rows, counts] = await Promise.all([
    auth.admin.from('hr_form_responses').select('number,submitted_at,questions,answers').eq('form_id', id)
      .lte('number', form.response_count).order('number', { ascending: false }).range(...pageRange(params.get('page'))),
    auth.admin.rpc('hr_form_counts', { p_form: id, p_through: form.response_count }),
  ]);
  if (rows.error || counts.error) return fail('Could not load responses.', 503);
  return json({ form, responses: rows.data, breakdowns: counts.data });
}

function pageRange(value: string | null): [number, number] {
  const page = Number(value);
  const start = Number.isSafeInteger(page) && page > 0 && page < 100_000_000 ? page * PAGE_SIZE : 0;
  return [start, start + PAGE_SIZE - 1];
}

export async function POST(request: Request) {
  const auth = await requireCandidateAccess(new URL(request.url).searchParams.get('orgId'), 'candidate_data');
  if (auth.error) return auth.error;
  const parsed = changes.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Invalid form.', 400);
  const change = parsed.data;
  const table = auth.admin.from('hr_forms');
  if (change.action === 'create') {
    const saved = await table.insert({ ...change.form, id: change.id, organization_id: auth.orgId, created_by: auth.user.id });
    if (saved.error && saved.error.code !== '23505') return fail('Could not create the form.', 503);
    if (saved.error) {
      const existing = await auth.admin.from('hr_forms').select('id').eq('id', change.id).eq('organization_id', auth.orgId).eq('created_by', auth.user.id).maybeSingle();
      if (existing.error) return fail('Could not confirm the form was created.', 503);
      if (!existing.data) return fail('Could not create the form.', 409);
    }
    return json({ id: change.id });
  }
  if (change.action === 'save') {
    const saved = await table.update({ ...change.form, status: change.status, version: change.version + 1,
      updated_at: new Date().toISOString() }).eq('id', change.id).eq('organization_id', auth.orgId)
      .eq('version', change.version).select(detailColumns).maybeSingle();
    if (saved.error) return fail('Could not save the form.', 503);
    return saved.data ? json(saved.data) : fail('The form changed. Reload it before saving.', 409);
  }
  if (change.action === 'importQuestions') {
    const limited = rateLimited('hr-form-import', auth.user.id, { maxRequests: 10, windowMs: 60_000 });
    if (limited) return limited;
    const record = await table.select('id').eq('id', change.id).eq('organization_id', auth.orgId).maybeSingle();
    if (record.error) return fail('Could not load the form.', 503);
    if (!record.data) return fail('Unknown form.', 404);
    try {
      const imported = await importQuestions(change.text);
      return imported.questions.length || imported.welcome_message || imported.thank_you_message
        ? json(imported) : fail('Include a form question, welcome message or thank-you message.', 422);
    } catch {
      return fail('AI could not read these questions. Try again or paste a smaller section.', 503);
    }
  }
  const limited = rateLimited('hr-form-analysis', auth.user.id, { maxRequests: 10, windowMs: 60_000 });
  if (limited) return limited;
  const record = await table.select(detailColumns).eq('id', change.id).eq('organization_id', auth.orgId).maybeSingle();
  if (record.error) return fail('Could not load the form.', 503);
  if (!record.data) return fail('Unknown form.', 404);
  const form = record.data as unknown as ManagedForm;
  if (change.action === 'sheets') {
    if (!form.response_count) return fail('Collect a response before opening the responses in Google Sheets.', 400);
    try {
      const grant = await providerGrant(auth.admin, auth.orgId, 'google_sheets');
      const file = await responsesWorkbook(form, await allResponses(auth.admin, form));
      return json({ url: await uploadToSheets(grant.headers, exportName(form.title) + ' ' + new Date().toISOString().slice(0, 10), file) });
    } catch (error) {
      if (error instanceof CandidateActionError && error.status === 409) return fail('Connect Google Sheets once to open responses there.', 409);
      if (error instanceof CandidateActionError) return fail(error.message, error.status);
      return fail((error as Error).message?.startsWith('Google Sheets') ? (error as Error).message : 'Could not open Google Sheets. Try again.', 503);
    }
  }
  if (change.action !== 'analyse') return reports(auth, form, change);
  if (!form.response_count) return fail('Collect a response before running an overview.', 400);
  const [rows, counts] = await Promise.all([
    auth.admin.from('hr_form_responses').select('number,submitted_at,questions,answers').eq('form_id', form.id)
      .lte('number', form.response_count).order('number', { ascending: false }).limit(60),
    auth.admin.rpc('hr_form_counts', { p_form: form.id, p_through: form.response_count }),
  ]);
  if (rows.error || counts.error) return fail('Could not load responses for analysis.', 503);
  try {
    const overview = await analyseForm(form.title, form.response_count, counts.data, rows.data);
    const saved = await auth.admin.from('hr_forms').update({ overview }).eq('id', form.id).eq('organization_id', auth.orgId)
      .eq('version', form.version).eq('response_count', form.response_count)
      .select('id').maybeSingle();
    if (saved.error) return fail('Could not save the overview.', 503);
    return saved.data ? json({ overview }) : fail('The form or its responses changed during analysis. Refresh and try again.', 409);
  } catch {
    return fail('AI analysis is temporarily unavailable. You can still review all responses and try again.', 503);
  }
}

type Auth = Extract<Awaited<ReturnType<typeof requireCandidateAccess>>, { orgId: string }>;
type ReportChange = Exclude<z.infer<typeof changes>, { action: 'create' | 'save' | 'analyse' | 'importQuestions' | 'sheets' }>;
const turn = (role: ChatTurn['role'], text: string): ChatTurn => ({ role, text, at: new Date().toISOString() });

// Saved AI reports. A report is rewritten only by 'report' (new) or 'reportRegenerate'; 'reportEdit' changes the sections it names.
async function reports(auth: Auth, form: ManagedForm, change: ReportChange) {
  const table = () => auth.admin.from('hr_form_reports');
  if (change.action === 'reports') {
    const list = await table().select(reportColumns).eq('form_id', form.id).eq('organization_id', auth.orgId).order('updated_at', { ascending: false }).limit(50);
    return list.error ? fail('Could not load reports.', 503) : json({ reports: list.data });
  }
  if (change.action === 'reportDelete') {
    const gone = await table().delete().eq('id', change.reportId).eq('form_id', form.id).eq('organization_id', auth.orgId);
    return gone.error ? fail('Could not delete the report.', 503) : json({ deleted: true });
  }
  if (!form.response_count) return fail('Collect a response before writing a report.', 400);
  let existing: Report | null = null;
  if (change.action !== 'report') {
    const found = await table().select(reportColumns).eq('id', change.reportId).eq('form_id', form.id).eq('organization_id', auth.orgId).maybeSingle();
    if (found.error) return fail('Could not load the report.', 503);
    if (!found.data) return fail('This report was deleted.', 404);
    existing = found.data as Report;
    if (existing.version !== change.version) return fail('This report changed in another window. Reload it and try again.', 409);
  }
  const [rows, counts] = await Promise.all([allResponses(auth.admin, form).catch(() => null), auth.admin.rpc('hr_form_counts', { p_form: form.id, p_through: form.response_count })]);
  if (!rows || counts.error) return fail('Could not load responses for the report.', 503);
  const data = reportData(form.title, form.questions, counts.data as Breakdown[], [...rows].reverse());
  try {
    if (change.action === 'report') {
      const written = await writeReport(change.prompt, data);
      const report = { id: change.reportId, form_id: form.id, organization_id: auth.orgId, created_by: auth.user.id, title: written.title,
        prompt: change.prompt, sections: written.sections, through: form.response_count, version: 1,
        chat: [turn('user', change.prompt || 'Write a general report.'), turn('assistant', `Wrote “${written.title}” from ${form.response_count} responses.`)] };
      const saved = await table().insert(report).select(reportColumns).single();
      return saved.error ? fail('Could not save the report.', 503) : json({ report: saved.data });
    }
    const current = existing!;
    const next = change.action === 'reportRegenerate'
      ? await writeReport(current.prompt, data).then(w => ({ title: w.title, sections: w.sections, through: form.response_count,
        chat: [...current.chat, turn('user', 'Regenerate the report.'), turn('assistant', `Rewrote the whole report from ${form.response_count} responses.`)] }))
      : await editReport(current.sections, change.request, change.target, data).then(e => ({ title: current.title, sections: e.sections, through: current.through,
        chat: [...current.chat, turn('user', change.request), turn('assistant', e.reply)] }));
    const saved = await table().update({ ...next, chat: next.chat.slice(-100), version: current.version + 1, updated_at: new Date().toISOString() })
      .eq('id', current.id).eq('organization_id', auth.orgId).eq('version', current.version).select(reportColumns).maybeSingle();
    if (saved.error) return fail('Could not save the report.', 503);
    return saved.data ? json({ report: saved.data }) : fail('This report changed in another window. Reload it and try again.', 409);
  } catch (error) {
    const message = (error as Error).message ?? '';
    return fail(/part of the report|no longer exists/.test(message) ? message : 'AI could not finish the report. Try again, or rephrase your request.', 503);
  }
}
