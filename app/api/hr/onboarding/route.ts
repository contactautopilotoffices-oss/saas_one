import { NextResponse } from 'next/server';
import { z } from 'zod';
import { isCallerError, isInternalOrgMember, resolveCaller } from '@/backend/lib/auth/callerAccess';
import { getCandidatesAdmin } from '@/backend/lib/candidates/access';
import {
  documentResponse,
  onboardingFile,
  openOnboardingValue,
  readDocumentBody,
  sealVerificationReport,
} from '@/backend/lib/candidates/onboarding-documents';
import { onboardingInput } from '@/backend/lib/candidates/onboarding';
import { sendDueOnboardingMail } from '@/backend/lib/candidates/onboarding-document-mail';
import { escapeReviewText } from '@/backend/lib/candidates/review-page';
import { withWorkspaceChoices, workflowCsv, workflowInput, workflowRpc } from '@/backend/lib/candidates/onboarding-workflow';
import { errorResponse, rateLimited } from '../../candidates/_lib/auth';

export const runtime = 'nodejs';
const headers = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' };
const invalid = (error: string) => NextResponse.json({ error }, { status: 400, headers });
async function letterPdf(body: string, title: string) {
  const { renderPdf } = await import('@/backend/lib/reports/taskManagerUsage/renderPdf');
  return renderPdf(
    '<!doctype html><meta charset="utf-8"><style>@page{margin:22mm}body{font:12pt/1.6 sans-serif;white-space:pre-wrap;overflow-wrap:anywhere}</style><body>' +
      escapeReviewText(body) + '</body>',
    title,
  );
}

async function handle(request: Request) {
  const params = new URL(request.url).searchParams, org = params.get('org'), id = params.get('id');
  if (!z.uuid().safeParse(org).success || (id && !z.uuid().safeParse(id).success)) {
    return invalid('Choose a valid organization and case.');
  }
  const caller = await resolveCaller(request);
  if (isCallerError(caller)) return caller;
  if (!await isInternalOrgMember(caller, org!)) {
    return NextResponse.json({ error: 'Organization access required.' }, { status: 403, headers });
  }
  const limit = rateLimited('mh2-workflow', caller.userId, { maxRequests: 120, windowMs: 60_000 });
  if (limit) return limit;
  const db = getCandidatesAdmin(), base = { p_org: org, p_actor: caller.userId };
  const rpc = (name: string, args: Record<string, unknown> = {}) =>
    workflowRpc(db, name, { ...base, ...args });
  // Send the emails an action created before answering, so the case shows them as sent; a failed one is retried by the cron.
  const sendNow = () => sendDueOnboardingMail(db, 50, 12_000).catch(() => undefined);
  try {
    if (request.method === 'PATCH' || request.method === 'DELETE') {
      const entry = params.get('history');
      if (id && entry && /^[1-9]\d{0,17}$/.test(entry)) {
        await rpc('mh2_deny_history_change', { p_case: id, p_entry: entry, p_method: request.method });
      }
      return NextResponse.json({ error: 'Onboarding history is read-only.' }, { status: 403, headers });
    }
    if (request.method === 'GET' && params.has('existing')) {
      return Response.json(await rpc('mh2_existing_cases'), { headers });
    }
    if (request.method === 'POST' && id && params.has('adopt')) {
      return Response.json({ result: { intakeId: await rpc('mh2_adopt', { p_case: id }) } }, { headers });
    }
    const document = params.get('document');
    if (
      id && document && z.uuid().safeParse(document).success && params.has('generate') &&
      request.method === 'POST'
    ) {
      const body = await rpc('mh2_appointment_source', { p_case: id });
      const bytes = await letterPdf(body, 'Appointment letter');
      await onboardingFile(
        db,
        { org: org!, id, item: document, actor: caller.userId, email: null, purpose: 'appointment' },
        bytes,
        undefined,
        body,
      );
      return Response.json({ ok: true }, { headers });
    }
    if (id && document && z.uuid().safeParse(document).success) {
      const upload = request.method === 'PUT';
      if (request.method !== 'GET' && !upload) return invalid('Choose a document action.');
      const result = await onboardingFile(db, {
        org: org!,
        id,
        item: document,
        actor: caller.userId,
        email: null,
        purpose: upload ? 'appointment' : 'submission',
      }, upload ? await readDocumentBody(request) : undefined);
      return result
        ? documentResponse(result, 'onboarding-document')
        : Response.json({ ok: true }, { headers });
    }
    if (request.method === 'GET') {
      if (id && params.has('letter')) {
        const letter = params.get('letter');
        if (!z.uuid().safeParse(letter).success) return invalid('Choose a released letter.');
        const issued = await rpc('mh2_released_letter', { p_case: id, p_letter: letter });
        return documentResponse({
          type: 'application/pdf',
          bytes: await letterPdf(
            issued.body,
            issued.outcome === 'extend' ? 'Extension letter' : 'Confirmation letter',
          ),
        }, 'probation-letter');
      }
      if (params.has('payroll')) {
        const month = params.get('payroll') + '-01', exporting = params.has('export');
        if (!z.iso.date().safeParse(month).success) return invalid('Choose a payroll month.');
        const result = await rpc('mh2_payroll', { p_month: month, p_export: exporting });
        if (exporting) {
          return new Response(
            workflowCsv(result.rows, [
              'Employee code',
              'Employee',
              'Actual joining',
              'Payroll month',
              'Offered CTC',
              'Salary structure',
              'Approval reference',
              'PF eligible',
              'Arrears',
              'Approved breakup',
            ]),
            {
              headers: {
                ...headers,
                'Content-Type': 'text/csv; charset=utf-8',
                'Content-Disposition': 'attachment; filename="joiners-' + month.slice(0, 7) + '.csv"',
              },
            },
          );
        }
        return Response.json(result, { headers });
      }
      if (params.has('export')) {
        return new Response(workflowCsv(await rpc('mh2_export')), {
          headers: {
            ...headers,
            'Content-Type': 'text/csv; charset=utf-8',
            'Content-Disposition': 'attachment; filename="onboarding.csv"',
          },
        });
      }
      if (id && params.has('report')) {
        return documentResponse({
          type: 'application/pdf',
          bytes: openOnboardingValue(
            Buffer.from([org, id, 'verification'].join('/')),
            await rpc('mh2_read_report', { p_id: id }),
          ),
        }, 'verification-report');
      }
      const item = params.get('identifier');
      if (id && item && z.uuid().safeParse(item).success) {
        const value = await rpc('mh2_read_identifier', { p_case: id, p_item: item });
        return Response.json({
          value: openOnboardingValue(Buffer.from([org, id, item, value.code].join('/')), value.ciphertext)
            .toString('utf8'),
        }, { headers });
      }
      const offset = Number(params.get('offset') || 0);
      if (!Number.isSafeInteger(offset) || offset < 0) return invalid('Invalid page.');
      if (id && params.has('setup')) return Response.json(await rpc('mh2_setup_detail', { p_case: id }), { headers });
      const tab = params.get('board');
      if (tab) {
        return Response.json(await rpc('mh2_board', {
          p_tab: tab,
          p_search: (params.get('search') || '').slice(0, 160),
          p_offset: offset,
        }), { headers });
      }
      return Response.json(
        id ? await rpc('mh2_detail', { p_id: id }) : await withWorkspaceChoices(db, org!, await rpc('mh2_workspace', {
          p_search: (params.get('search') || '').slice(0, 160),
          p_offset: offset,
        })),
        { headers },
      );
    }
    if (request.method === 'PUT') {
      const outcome = z.enum(['clear', 'discrepancy', 'unable']).safeParse(params.get('outcome'));
      const revision = Number(params.get('revision'));
      if (
        !id || !params.has('revision') || !Number.isSafeInteger(revision) || revision < 0 || !outcome.success
      ) return invalid('Choose the verification outcome and attach the report.');
      const report = sealVerificationReport(org!, id, await readDocumentBody(request));
      await rpc('mh2_command', {
        p_case: id,
        p_revision: revision,
        p_input: { action: 'verification', outcome: outcome.data, report },
      });
      await sendNow();
      return Response.json({ ok: true }, { headers });
    }
    let json: unknown;
    try {
      json = JSON.parse((await readDocumentBody(request, 150_000)).toString('utf8'));
    } catch {
      return invalid('Enter a valid onboarding request under 150 KB.');
    }
    const review = onboardingInput.safeParse(json);
    if (review.success && review.data.action === 'review') {
      await rpc('recruitment_write_onboarding', {
        p_name: caller.email || 'HR Operations',
        p_input: review.data,
      });
      return Response.json({ ok: true }, { headers });
    }
    const body = workflowInput.safeParse(json);
    if (!body.success) {
      return invalid(
        body.error.issues.map((i) => i.path.join('.') + ' ' + i.message).join(', ').slice(0, 600),
      );
    }
    const p = body.data;
    const data = p.kind === 'setup'
      ? await rpc('mh2_setup_case', { p_case: p.id, p_revision: p.revision, p_input: p.input })
      : p.kind === 'remind'
      ? p.item
        ? await rpc('mh2_document_reminder', { p_case: p.id, p_item: p.item })
        : await rpc('mh2_asset_reminder', { p_case: p.id })
      : p.kind === 'activation'
      ? await rpc('mh2_activation_email', { p_case: p.id })
      : p.kind === 'link'
      ? await rpc('mh2_member_case_link', { p_case: p.id, p_candidate: p.candidate, p_reason: p.reason })
      : p.kind === 'config'
      ? await rpc('mh2_configure', { p_input: p.setting })
      : p.kind === 'intake'
      ? await rpc('mh2_update_intake', {
        p_id: p.id,
        p_revision: p.revision,
        p_profile: p.profile,
        p_decision: p.decision || null,
      })
      : await rpc('mh2_command', { p_case: p.id, p_revision: p.revision, p_input: p.input }).catch(
        async (error) => {
          if (['join', 'separate'].includes(p.input.action) && error.status === 503) {
            await rpc('mh2_queue_retry', { p_case: p.id, p_revision: p.revision, p_input: p.input });
          }
          throw error;
        },
      );
    await sendNow();
    return Response.json({ result: data }, { headers });
  } catch (error) {
    return errorResponse(error, 'Unable to complete this onboarding request.');
  }
}
export const GET = handle;
export const POST = handle;
export const PUT = handle;
export const PATCH = handle;
export const DELETE = handle;
