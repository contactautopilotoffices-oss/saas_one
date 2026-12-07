import { NextResponse } from 'next/server';
import { rateLimited } from '@/app/api/candidates/_lib/auth';
import { getCandidatesAdmin } from '@/backend/lib/candidates/access';
import { publicInterview } from '@/backend/lib/candidates/interview-page';
import { interviewJdPdf } from '@/backend/lib/candidates/interview-jd-pdf';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 120;

export async function GET(request: Request, { params }: { params: Promise<{ token: string }> }) {
  const ip = request.headers.get('x-forwarded-for')?.split(',')[0].trim() || request.headers.get('x-real-ip') || 'unknown';
  const limited = rateLimited('interview-jd-download', ip, { maxRequests: 12, windowMs: 60_000 });
  if (limited) return limited;
  const { token } = await params;
  const headers = { 'Cache-Control': 'private, no-store' };
  try {
    const page = await publicInterview(getCandidatesAdmin(), token);
    if (!page || !(page.jd || page.summary)) return NextResponse.json({ error: 'Job description unavailable.' }, { status: 404, headers });
    const pdf = await interviewJdPdf(page);
    return new Response(new Uint8Array(pdf), { headers: {
      ...headers, 'Content-Type': 'application/pdf', 'Content-Disposition': 'attachment; filename="job-description.pdf"',
    } });
  } catch (error) {
    console.error('[interview] JD download failed', error instanceof Error ? error.name : 'Unknown error');
    return NextResponse.json({ error: 'Could not download the job description.' }, { status: 500, headers });
  }
}
