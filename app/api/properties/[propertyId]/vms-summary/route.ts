import { NextRequest, NextResponse } from 'next/server';
import { resolveCaller, isCallerError, forbidden, guardProperty } from '@/backend/lib/auth/callerAccess';
import { supabaseAdmin } from '@/backend/lib/supabase/admin';

/**
 * GET /api/properties/[propertyId]/vms-summary
 * Property-level visitor summary. Uses supabaseAdmin to bypass visitor_logs RLS.
 * Query params: period = 'today' | 'month' | 'all'
 */
export async function GET(
    request: NextRequest,
    { params }: { params: Promise<{ propertyId: string }> }
) {
    const { propertyId } = await params;

    // Only someone who works at this property (or a master admin, for 'all') may read its counts.
    if (propertyId === 'all') {
        const caller = await resolveCaller(request);
        if (isCallerError(caller)) return caller;
        if (!caller.isMasterAdmin) return forbidden('Forbidden: no access to all properties');
    } else {
        const denied = await guardProperty(request, propertyId);
        if (denied) return denied;
    }

    const { searchParams } = new URL(request.url);
    const period = searchParams.get('period') || 'today';

    // Build date filter
    let startDate: Date | null = null;
    if (period === 'today') {
        startDate = new Date();
        startDate.setHours(0, 0, 0, 0);
    } else if (period === 'month') {
        startDate = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
        startDate.setHours(0, 0, 0, 0);
    }
    const periodFilter = startDate ? startDate.toISOString() : null;

    // --- Optimized Aggregation using SQL-side counts ---
    const visitorQuery = (q: any) => propertyId === 'all' ? q : q.eq('property_id', propertyId);

    const [totalStatsRes, checkedInRes, checkedOutRes] = await Promise.all([
        visitorQuery(supabaseAdmin.from('visitor_logs').select('id', { count: 'exact', head: true })).gte('checkin_time', periodFilter || '1970-01-01'),
        visitorQuery(supabaseAdmin.from('visitor_logs').select('id', { count: 'exact', head: true })).gte('checkin_time', periodFilter || '1970-01-01').is('checkout_time', null),
        visitorQuery(supabaseAdmin.from('visitor_logs').select('id', { count: 'exact', head: true })).gte('checkin_time', periodFilter || '1970-01-01').not('checkout_time', 'is', null),
    ]);

    return NextResponse.json({
        property_id: propertyId,
        period,
        total_visitors: totalStatsRes.count || 0,
        checked_in: checkedInRes.count || 0,
        checked_out: checkedOutRes.count || 0,
    });
}
