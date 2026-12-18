import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/frontend/utils/supabase/admin';
import { closeExpiredPendingValidationTickets } from '@/backend/lib/ticketing/autoCloseValidation';

/**
 * GET /api/cron/close-pending-validation
 * Daily cron job that closes `pending_validation` tickets whose work was completed
 * over 30 days ago (based on `resolved_at`, falling back to `updated_at`).
 */
export async function GET(request: NextRequest) {
    const secret = process.env.CRON_SECRET;
    if (!secret || request.headers.get('authorization') !== `Bearer ${secret}`) {
        return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    try {
        const adminSupabase = createAdminClient();
        const result = await closeExpiredPendingValidationTickets(adminSupabase);

        return NextResponse.json({
            success: result.errors.length === 0,
            cutoff: result.cutoffIso,
            checked: result.checkedCount,
            eligible: result.eligibleCount,
            closed: result.closedCount,
            errors: result.errors,
        });
    } catch (error) {
        console.error('[ClosePendingValidation Cron] Error:', error);
        return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
    }
}
