import { NextResponse } from 'next/server';
import { indiaDay } from '@/backend/lib/candidates/workdays';
import { supabaseAdmin } from '@/backend/lib/supabase/admin';

export const runtime = 'nodejs';

export async function GET(request: Request) {
    const secret = process.env.CRON_SECRET;
    if (!secret || request.headers.get('authorization') !== `Bearer ${secret}`) {
        return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    const { data, error } = await supabaseAdmin.rpc('hr_exit_run_due', { p_today: indiaDay(new Date()) });
    if (error) {
        console.error('[hr-exit] due actions failed', error);
        return NextResponse.json({ error: 'Could not process due exit actions.' }, { status: 500 });
    }
    return NextResponse.json(data);
}
