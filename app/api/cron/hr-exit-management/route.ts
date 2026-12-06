import { NextResponse } from 'next/server';
import { indiaDay } from '@/backend/lib/candidates/workdays';
import { supabaseAdmin } from '@/backend/lib/supabase/admin';

import { companyEmail } from '@/backend/lib/candidates/company-email';
import { workflowCsv } from '@/backend/lib/candidates/onboarding-workflow';
import { clearanceEvidence, exitRpc, settlementColumns } from '@/backend/lib/hr-exit/mh6';

export const runtime = 'nodejs';
export const maxDuration = 60;

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const { data, error } = await supabaseAdmin.rpc('hr_exit_run_due', { p_today: indiaDay(new Date()) });
  if (error) {
    console.error('[hr-exit] due actions failed', error);
  }
  try {
    const received = await exitRpc(supabaseAdmin, 'mh6_run_inbound');
    const cases = await exitRpc(supabaseAdmin, 'mh6_tick');
    const until = Date.now() + 35_000;
    let sent = 0;
    while (sent < 20 && Date.now() < until) {
      const counts = await Promise.allSettled(['vendor', 'personal'].map(async (audience) => {
        const job = await exitRpc(supabaseAdmin, 'mh6_' + audience + '_claim');
        if (!job) return 0;
        if (job.purpose === 'payroll_review') {
          await companyEmail(
            supabaseAdmin,
            job.org,
            job.recipient,
            'Settlement review reopened',
            'HR has reopened exit case ' + job.caseId +
              ' for review. Refer to the original settlement reference.',
          );
        } else if (audience === 'personal') {
          const origin = new URL(process.env.NEXT_PUBLIC_APP_URL || process.env.APP_URL || '');
          if (origin.protocol !== 'https:') throw new Error('Configure the HTTPS employee portal.');
          await companyEmail(
            supabaseAdmin,
            job.org,
            job.recipient,
            'Your exit case has an update',
            '<p>There is an update to your exit case. Sign in to view your status and documents.</p><a href="' +
              origin.origin + '/my-exit">My exit documents</a>',
          );
        } else {
          await companyEmail(
            supabaseAdmin,
            job.org,
            job.recipient,
            'Settlement input released',
            'HR Operations has released settlement input version ' + Number(job.version) +
              '. The settlement file and signed clearance record are attached.',
            [{
              filename: 'settlement-' + job.id + '.csv',
              content: Buffer.from(workflowCsv(job.packet.rows, settlementColumns)),
              contentType: 'text/csv',
            }, {
              filename: 'signed-clearance-' + job.id + '.txt',
              content: Buffer.from(clearanceEvidence(job.packet)),
              contentType: 'text/plain',
            }],
          );
        }
        await exitRpc(supabaseAdmin, 'mh6_' + audience + '_done', { k: job.id, token: job.claim });
        return 1;
      }));
      if (counts.some((result) => result.status === 'rejected')) throw new Error('Exit mail pending retry.');
      const completed = counts.reduce(
        (n, result) => n + (result.status === 'fulfilled' ? result.value : 0),
        0,
      );
      if (!completed) break;
      sent += completed;
    }
    return NextResponse.json({ ...data, received, cases, sent, legacyPendingRetry: Boolean(error) }, {
      status: error ? 503 : 200,
    });
  } catch {
    return NextResponse.json({ error: 'Exit workflow delivery pending retry.' }, { status: 503 });
  }
}
