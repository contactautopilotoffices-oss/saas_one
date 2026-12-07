import { z } from 'zod';
import { getCandidatesAdmin } from '@/backend/lib/candidates/access';
import { answerBody, validateAnswers, type PublicForm } from '@/backend/lib/hr-forms/schema';
import { rateLimited } from '../../../candidates/_lib/auth';
import { getClientIP } from '@/frontend/utils/rate-limiter';

type Context = { params: Promise<{ token: string }> };
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
const unavailable = () => json({ error: 'This form is closed or the link is unavailable.' }, 404);
async function lookup(token: string) {
  if (!z.uuid().safeParse(token).success) return { error: unavailable() };
  const { data, error } = await getCandidatesAdmin().from('hr_forms').select('id,status,title,description,welcome_message,thank_you_message,questions,version')
    .eq('share_token', token).maybeSingle();
  if (error) return { error: json({ error: 'Could not load this form. Try again.' }, 503) };
  return data ? { form: data as PublicForm & { id: string; status: string } } : { error: unavailable() };
}
export async function GET(_request: Request, { params }: Context) {
  const result = await lookup((await params).token);
  if (result.error) return result.error;
  const { title, description, welcome_message, questions, version, status } = result.form;
  return status === 'open' ? json({ title, description, welcome_message, questions, version }) : unavailable();
}
const submission = z.object({ id: z.uuid(), version: z.number().int().positive(), answers: answerBody }).strict();
export async function POST(request: Request, { params }: Context) {
  const { token } = await params;
  const limited = rateLimited('hr-form-submit', getClientIP(request),
    { maxRequests: 60, windowMs: 60_000 });
  if (limited) return limited;
  if (!request.headers.get('content-type')?.startsWith('application/json')) return json({ error: 'Expected JSON.' }, 415);
  const maxBytes = 1024 * 1024;
  if (Number(request.headers.get('content-length')) > maxBytes) return json({ error: 'Response too large.' }, 413);
  const result = await lookup(token);
  if (result.error) return result.error;
  const raw = await request.text().catch(() => '');
  if (Buffer.byteLength(raw) > maxBytes) return json({ error: 'Response too large.' }, 413);
  let body: unknown;
  try { body = JSON.parse(raw); } catch { return json({ error: 'Invalid response.' }, 400); }
  const parsed = submission.safeParse(body);
  if (!parsed.success) return json({ error: 'Check your answers and try again.' }, 400);
  const changed = () => json({ error: 'HR updated this form. Reload it to answer the current questions.' }, 409);
  const received = () => json({ received: true, thank_you_message: result.form.thank_you_message });
  if (result.form.version !== parsed.data.version || result.form.status !== 'open') {
    // A successful submission can lose its acknowledgement just before HR edits or closes the form.
    const receipt = await getCandidatesAdmin().from('hr_form_responses').select('number')
      .eq('form_id', result.form.id).eq('submission_id', parsed.data.id).maybeSingle();
    if (receipt.error) return json({ error: 'Could not confirm your response. Please try again.' }, 503);
    if (receipt.data) return received();
    return result.form.status === 'open' ? changed() : unavailable();
  }
  let answers;
  try { answers = validateAnswers(result.form.questions, parsed.data.answers); }
  catch (error) { return json({ error: (error as Error).message }, 400); }
  const saved = await getCandidatesAdmin().rpc('hr_form_submit', {
    p_token: token, p_version: parsed.data.version, p_submission: parsed.data.id, p_answers: answers,
  });
  if (saved.error) return json({ error: 'Could not confirm your response. Please try again.' }, 503);
  if (saved.data === 'changed') return changed();
  return saved.data === 'received' ? received() : unavailable();
}
