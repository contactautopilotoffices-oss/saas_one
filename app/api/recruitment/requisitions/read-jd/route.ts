import { NextResponse } from 'next/server';
import { requireOrgMember, errorResponse, UUID, rateLimited } from '../../_lib/auth';
import { WRITE_RATE_LIMIT } from '@/backend/lib/candidates/config';
import { departmentMayEdit, getRequisition, rolesOf, scanRequisitionPdf } from '@/backend/lib/candidates/requisitions';
import { readRequisitionJd } from '../_lib/form';

export async function POST(request: Request) {
  const query = new URL(request.url).searchParams;
  const auth = await requireOrgMember(query.get('orgId'));
  if (auth.error) return auth.error;
  try {
    if (!auth.access.canRaise) {
      const id = query.get('id');
      if (!id || !UUID.test(id)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
      const { requisition } = await getRequisition(auth.admin, auth.orgId, id);
      if (!departmentMayEdit(requisition, auth.user.id, await rolesOf(auth.admin, auth.user.id, auth.orgId)))
        return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }
    const limit = rateLimited('write', auth.user.id, WRITE_RATE_LIMIT);
    if (limit) return limit;
    const file = (await request.formData()).get('jd');
    if (!(file instanceof File)) return NextResponse.json({ error: 'Choose a PDF.' }, { status: 400 });
    const jd = await readRequisitionJd(file);
    const text = jd?.text || (jd?.pdfBase64 && (await scanRequisitionPdf(Buffer.from(jd.pdfBase64, 'base64'))));
    return NextResponse.json({ text: text || '' }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    return errorResponse(e, 'Could not read the JD PDF');
  }
}
