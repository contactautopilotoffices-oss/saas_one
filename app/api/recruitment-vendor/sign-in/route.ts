import { z } from 'zod';
import { getCandidatesAdmin } from '@/backend/lib/candidates/access';
import { createClient } from '@/frontend/utils/supabase/server';
import { rateLimited, readJson } from '../../candidates/_lib/auth';

export async function POST(request: Request) {
  const body = await readJson(request);
  if (body instanceof Response) return body;
  const input = z.email().max(250).safeParse(body.email);
  if (!input.success) return Response.json({ error: 'Enter your invited email address.' }, { status: 400 });
  const email = input.data.toLowerCase();
  const limit = { maxRequests: 5, windowMs: 600000 };
  const limited =
    rateLimited(
      'vendor-login-ip',
      request.headers.get('x-forwarded-for')?.split(',')[0] ?? 'unknown',
      limit,
    ) || rateLimited('vendor-login-email', email, limit);
  if (limited) return limited;
  const grant = await getCandidatesAdmin()
    .from('recruitment_vendor_jobs')
    .select('id')
    .eq('email', email)
    .eq('active', true)
    .limit(1);
  if (grant.error) return Response.json({ error: 'Sign-in is temporarily unavailable.' }, { status: 503 });
  if (grant.data?.length) {
    const client = await createClient();
    const { error } = await client.auth.signInWithOtp({ email, options: { shouldCreateUser: true } });
    if (error) console.error('[recruitment-vendor] code delivery', error.code);
  }
  return Response.json({ ok: true }, { headers: { 'Cache-Control': 'no-store' } });
}
