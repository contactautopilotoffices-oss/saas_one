import { NextRequest, NextResponse } from 'next/server';
import { runPratikshaPortfolio } from '@/backend/lib/agents/pratikshaWorker';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function GET(request: NextRequest) {
    const secret = process.env.CRON_SECRET;
    if (!secret || request.headers.get('authorization') !== `Bearer ${secret}`) {
        return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    try {
        const result = await runPratikshaPortfolio();
        return NextResponse.json(result, { status: result.failures.length ? 207 : 200 });
    } catch (error) {
        console.error('[Pratiksha]', error instanceof Error ? error.message : String((error as { code?: string })?.code ?? 'unknown'));
        return NextResponse.json({ error: 'Could not refresh Pratiksha ticket reviews.' }, { status: 500 });
    }
}
