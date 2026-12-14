import { createHash } from 'node:crypto';
import { createClient } from '@/frontend/utils/supabase/server';
import { getCandidatesAdmin } from '@/backend/lib/candidates/access';
import { MAX_RESUME_BYTES } from '@/backend/lib/candidates/applications';
import { RESUME_BUCKET } from '@/backend/lib/candidates/config';
import { parseEmail, parsePhone } from '@/backend/lib/candidates/normalize';
import { firstStage } from '@/backend/lib/candidates/stage-list';
import { loadStages } from '@/backend/lib/candidates/stages';
import { UUID, rateLimited } from '../candidates/_lib/auth';
const headers = { 'Cache-Control': 'private, no-store' };
const fail = (error: string, status: number) => Response.json({ error }, { status, headers });
async function identity() {
  const db = await createClient();
  const {
    data: { user },
  } = await db.auth.getUser();
  return user?.email_confirmed_at && user.email ? { id: user.id, email: user.email.toLowerCase() } : null;
}
export async function GET() {
  const user = await identity();
  if (!user) return fail('Sign in with the invited email address.', 401);
  const { data, error } = await getCandidatesAdmin().rpc('recruitment_vendor_portal', {
    p_user: user.id,
    p_email: user.email,
  });
  return error
    ? fail('Could not load shared roles.', 503)
    : Response.json({ email: user.email, jobs: data }, { headers });
}
export async function POST(request: Request) {
  const user = await identity();
  if (!user) return fail('Sign in to submit a candidate.', 401);
  const limited = rateLimited('vendor-submit', user.id, { maxRequests: 20, windowMs: 60000 });
  if (limited) return limited;
  if (Number(request.headers.get('content-length')) > MAX_RESUME_BYTES + 65536)
    return fail('The résumé exceeds 4 MB.', 413);
  const form = await request.formData().catch(() => null);
  if (!form) return fail('Choose a résumé and complete the form.', 400);
  const job = String(form.get('job')),
    id = String(form.get('id')),
    name = String(form.get('name') ?? '').trim();
  const email = parseEmail(form.get('email')),
    phone = parsePhone(form.get('phone')),
    file = form.get('resume');
  if (
    !UUID.test(job) ||
    !UUID.test(id) ||
    !name ||
    name.length > 120 ||
    !email.key ||
    form.get('consent') !== 'true' ||
    (form.get('phone') && !phone.key)
  )
    return fail('Check the candidate details and confirm their permission.', 400);
  if (!(file instanceof File) || !file.size || file.size > MAX_RESUME_BYTES)
    return fail('Attach a PDF or DOCX résumé up to 4 MB.', 400);
  const db = getCandidatesAdmin();
  const grant = await db
    .from('recruitment_vendor_jobs')
    .select('organization_id,vendor_user_id')
    .eq('id', job)
    .eq('email', user.email)
    .eq('active', true)
    .maybeSingle();
  if (grant.error) return fail('Could not verify vendor access.', 503);
  if (!grant.data || (grant.data.vendor_user_id && grant.data.vendor_user_id !== user.id))
    return fail('Role unavailable.', 403);
  const bytes = Buffer.from(await file.arrayBuffer());
  const pdf = /\.pdf$/i.test(file.name) && bytes.subarray(0, 5).toString() === '%PDF-';
  const docx =
    /\.docx$/i.test(file.name) &&
    bytes.length >= 4 &&
    bytes.readUInt32LE(0) === 0x04034b50 &&
    bytes.includes(Buffer.from('word/document.xml'));
  if (!pdf && !docx) return fail('Choose a valid PDF or DOCX file.', 400);
  const sha = createHash('sha256').update(bytes).digest('hex'),
    org = grant.data.organization_id;
  const path = 'vendor/' + org + '/' + job + '/' + user.id + '/' + id + '/' + sha + (pdf ? '.pdf' : '.docx');
  const type = pdf
    ? 'application/pdf'
    : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  const { stages } = await loadStages(db, org);
  const store = db.storage.from(RESUME_BUCKET);
  const upload = await store.upload(path, bytes, { contentType: type, upsert: false });
  if (upload.error && !/duplicate|already exists/i.test(upload.error.message))
    return fail('Could not store the résumé. Try again.', 503);
  const result = await db.rpc('recruitment_vendor_submit', {
    p_job: job,
    p_user: user.id,
    p_email: user.email,
    p_id: id,
    p_profile: {
      full_name: name,
      email: email.value,
      email_key: email.key,
      phone: phone.value,
      phone_key: phone.key,
    },
    p_sha: sha,
    p_name: file.name.replace(/[\\/\r\n]/g, '_').slice(-180),
    p_type: type,
    p_size: bytes.length,
    p_stage: firstStage(stages).key,
  });
  if (result.error) {
    // A transport failure can follow a committed transaction. A retry reuses the same private object.
    if (['42501', 'P0002'].includes(result.error.code) && !upload.error) await store.remove([path]);
    return fail(
      ['42501', 'P0002'].includes(result.error.code)
        ? 'Role unavailable.'
        : 'Could not confirm submission. Retry with the same details.',
      result.error.code === '42501' ? 403 : 409,
    );
  }
  if (!result.data.keep) await store.remove([path]);
  return Response.json({ ok: true }, { headers });
}
