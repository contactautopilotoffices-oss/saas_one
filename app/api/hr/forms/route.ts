import { z } from 'zod';
import { requireCandidateAccess, rateLimited } from '../../candidates/_lib/auth';
import { definition, MAX_PASTE_LENGTH, PAGE_SIZE, type ManagedForm } from '@/backend/lib/hr-forms/schema';
import { importQuestions } from '@/backend/lib/hr-forms/import-questions';
import { analyseForm } from '@/backend/lib/hr-forms/overview';

export const maxDuration = 60;

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } });
const fail = (error: string, status: number) => json({ error }, status);
const columns = 'id,title,status,response_count,updated_at';
const detailColumns = columns + ',description,welcome_message,thank_you_message,questions,version,share_token,overview';
const changes = z.discriminatedUnion('action', [
  z.object({ action: z.literal('create'), id: z.uuid(), form: definition }),
  z.object({ action: z.literal('save'), id: z.uuid(), version: z.number().int().positive(), status: z.enum(['draft','open','closed']), form: definition }),
  z.object({ action: z.literal('analyse'), id: z.uuid() }),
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
