import { z } from 'zod';
import { isCallerError, resolveCaller } from '@/backend/lib/auth/callerAccess';
import { supabaseAdmin as db } from '@/backend/lib/supabase/admin';
import { ExitError } from '@/backend/lib/hr-exit/workflow';
import {
  adminInput,
  clearanceEvidence,
  exitCommand,
  exitRpc,
  settlementColumns,
} from '@/backend/lib/hr-exit/mh6';
import { documentResponse, readDocumentBody } from '@/backend/lib/candidates/onboarding-documents';
import { escapeReviewText } from '@/backend/lib/candidates/review-page';
import { workflowCsv } from '@/backend/lib/candidates/onboarding-workflow';
import { checkRateLimit } from '@/frontend/utils/rate-limiter';
export const runtime = 'nodejs';
const headers = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' };
const json = (data: unknown, status = 200) => Response.json(data, { status, headers });
async function handle(req: Request) {
  const caller = await resolveCaller(req);
  if (isCallerError(caller)) return caller;
  if (!checkRateLimit('mh6:' + caller.userId, { maxRequests: 180, windowMs: 60_000 }).allowed) {
    return json({ error: 'Please try again in a minute.' }, 429);
  }
  const q = new URL(req.url).searchParams,
    u = caller.userId,
    o = q.get('org'),
    cid = q.get('case'),
    doc = q.get('document'),
    item = q.get('item');
  try {
    if (req.method === 'GET' && q.has('limited')) return json(await exitRpc(db, 'mh6_limited', { u }));
    if (
      !z.uuid().safeParse(o).success ||
      [cid, doc, item].some((v) => v !== null && !z.uuid().safeParse(v).success)
    ) return json({ error: 'Choose a valid organization and record.' }, 400);
    if (cid && doc && (req.method === 'GET' || req.method === 'POST' && q.has('ack'))) {
      const kind = q.get('kind') || 'letter', ack = req.method === 'POST';
      const data = await exitRpc(db, 'mh6_document', { o, u, cid, doc, kind, ack });
      if (ack) return json(data);
      const bytes = kind === 'payslip'
        ? Buffer.from(data, 'base64')
        : await (await import('@/backend/lib/reports/taskManagerUsage/renderPdf')).renderPdf(
          '<meta charset="utf-8"><style>body{white-space:pre-wrap;font:12pt/1.6 sans-serif;margin:2cm}</style>' +
            escapeReviewText(data.body),
          'Exit letter',
        );
      return documentResponse({ bytes, type: 'application/pdf' }, kind === 'letter' ? data.kind : 'payslip');
    }
    if (req.method === 'GET') {
      if (q.has('alumni')) {
        const candidate = q.get('alumni');
        if (!z.uuid().safeParse(candidate).success) return json({ error: 'Invalid candidate.' }, 400);
        return json(await exitRpc(db, 'mh6_recruitment', { o, u, candidate }));
      }
      if (q.has('analytics')) return json(await exitRpc(db, 'mh6_analytics', { o, u }));
      if (cid && item && q.has('payroll')) {
        const data = await exitRpc(db, 'mh6_payroll_export', { o, u, cid, statement: item });
        if (q.has('clearance')) {
          const body = clearanceEvidence(data);
          const bytes = await (await import('@/backend/lib/reports/taskManagerUsage/renderPdf')).renderPdf(
            '<meta charset="utf-8"><style>body{white-space:pre-wrap;font:12pt/1.6 sans-serif}</style>' +
              escapeReviewText(body),
            'Signed clearance record',
          );
          return documentResponse({ bytes, type: 'application/pdf' }, 'signed-clearance');
        }
        return new Response(workflowCsv(data.rows, settlementColumns), {
          headers: {
            ...headers,
            'Content-Type': 'text/csv; charset=utf-8',
            'Content-Disposition': 'attachment; filename="settlement-' + item + '.csv"',
          },
        });
      }
      if (cid) return json(await exitRpc(db, 'mh6_read', { o, u, id_case: cid }));
      const offset = Number(q.get('offset') || 0);
      if (!Number.isSafeInteger(offset) || offset < 0) return json({ error: 'Invalid list offset.' }, 400);
      return json(
        await exitRpc(db, 'mh6_workspace', {
          o,
          u,
          search_text: (q.get('search') || '').slice(0, 160),
          page_offset: offset,
          risk_only: q.get('risk') === '1',
        }),
      );
    }
    if (req.method === 'PUT') {
      const period = q.get('period');
      if (!cid || !z.iso.date().safeParse(period).success) {
        return json({ error: 'Choose a case and payslip month.' }, 400);
      }
      const bytes = await readDocumentBody(req);
      if (
        bytes.subarray(0, 5).toString() !== '%PDF-' || !bytes.subarray(-1024).includes(Buffer.from('%%EOF'))
      ) return json({ error: 'Upload a PDF payslip.' }, 400);
      await exitRpc(db, 'mh6_payslip', { o, u, cid, period_start: period, pdf: bytes.toString('base64') });
      return json({ ok: true });
    }
    const body = JSON.parse((await readDocumentBody(req, 150000)).toString('utf8'));
    if (q.has('settings')) {
      const p = adminInput.parse(body);
      await exitRpc(db, 'mh6_admin', { o, u, p });
      return json({ ok: true });
    }
    const p = exitCommand.parse(body);
    const rev = Number(q.get('revision'));
    if (p.action !== 'start' && (!cid || !q.has('revision') || !Number.isSafeInteger(rev) || rev < 0)) {
      return json({ error: 'Refresh the case before saving.' }, 400);
    }
    const id = await exitRpc(db, 'mh6_command', { p_org: o, p_actor: u, p_case: cid, p_revision: rev, p });
    return json({ id });
  } catch (e) {
    if (e instanceof z.ZodError) {
      return json(
        { error: e.issues.map((i) => i.path.join('.') + ' ' + i.message).join(', ').slice(0, 600) },
        400,
      );
    }
    if (e instanceof SyntaxError) return json({ error: 'Invalid form data.' }, 400);
    if (e instanceof ExitError) return json({ error: e.message }, e.status);
    if (e instanceof Error && 'status' in e && typeof e.status === 'number') {
      return json({ error: e.message }, e.status);
    }
    console.error('[mh6] request failed');
    return json({ error: 'Exit service unavailable.' }, 503);
  }
}
export const GET = handle, POST = handle, PUT = handle;
