import { briefAccess } from '../access';
import { resumeStorage, resumeOpen, resumeLink } from '@/backend/lib/candidates/resumes';
import { interviewJdPdf } from '@/backend/lib/candidates/interview-jd-pdf';
import { rateLimited } from '@/app/api/candidates/_lib/auth';
import { z } from 'zod';
export const maxDuration = 120;

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { db, org, i, p, user } = await briefAccess(id);
  const query = new URL(request.url).searchParams;
  const headers = { 'Cache-Control': 'private, no-store' };
  if (query.get('type') === 'jd' && (p.summary || p.jd_text)) {
    const limited = rateLimited('interview-jd-download', user.id, { maxRequests: 12, windowMs: 60000 });
    if (limited) return limited;
    const pdf = await interviewJdPdf({
      role: p.title,
      department: p.department,
      location: p.location,
      summary: p.summary,
      jd: p.jd_text,
    });
    return new Response(new Uint8Array(pdf), {
      headers: {
        ...headers,
        'Content-Type': 'application/pdf',
        'Content-Disposition': 'attachment; filename="job-description.pdf"',
      },
    });
  }
  const file = query.get('cv');
  if (!z.uuid().safeParse(file).success) return new Response(null, { status: 404, headers });
  try {
    const storage = resumeStorage(db);
    if (query.has('preview')) {
      const opened = await resumeOpen(db, storage, org, file, i.candidate_id);
      return Response.json(opened, { headers });
    }
    const { url } = await resumeLink(db, storage, org, file, i.candidate_id);
    return new Response(null, { status: 302, headers: { ...headers, Location: url } });
  } catch (error) {
    console.error('[brief] CV unavailable', error instanceof Error ? error.name : 'Unknown error');
    return new Response('CV unavailable.', { status: 404, headers });
  }
}
