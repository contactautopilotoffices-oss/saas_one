import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/frontend/utils/supabase/admin';
import { resolveCaller, isCallerError, forbidden, isInternalOrgMember } from '@/backend/lib/auth/callerAccess';
import { buildCumulativeSummary, buildCatalogCategoryMap } from '@/backend/lib/procurement/cumulativeSummary';
import { generateCumulativeApprovalWorkbook } from '@/backend/lib/excel/requisitionExcelGenerator';

const MONTH_NAMES = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December',
];

export async function GET(request: NextRequest) {
    try {
        const { searchParams } = new URL(request.url);
        const organizationId = searchParams.get('organization_id');
        const monthParam = searchParams.get('month');
        const yearParam = searchParams.get('year');
        const statusParam = searchParams.get('status');
        const idsParam = searchParams.get('requisition_ids');
        const format = searchParams.get('format') || 'json';

        if (!organizationId) {
            return NextResponse.json({ error: 'organization_id is required' }, { status: 400 });
        }

        const caller = await resolveCaller(request);
        if (isCallerError(caller)) return caller;
        if (!(await isInternalOrgMember(caller, organizationId))) {
            return forbidden('Forbidden: no access to this organization');
        }

        const now = new Date();
        const targetMonth = monthParam && monthParam !== 'all' ? Number(monthParam) : now.getMonth() + 1;
        const targetYear = yearParam && yearParam !== 'all' ? Number(yearParam) : now.getFullYear();

        const admin = createAdminClient();

        let reqQuery = admin
            .from('property_monthly_requisitions')
            .select('id, organization_id, property_id, floor_tag, requisition_month, requisition_year, status, notes, property:properties!property_id(id, name)')
            .eq('organization_id', organizationId)
            .order('created_at', { ascending: false });

        if (monthParam && monthParam !== 'all') {
            reqQuery = reqQuery.eq('requisition_month', targetMonth);
        }
        if (yearParam && yearParam !== 'all') {
            reqQuery = reqQuery.eq('requisition_year', targetYear);
        }
        if (statusParam && statusParam !== 'all') {
            reqQuery = reqQuery.eq('status', statusParam);
        }
        if (idsParam) {
            const ids = idsParam.split(',').map(s => s.trim()).filter(Boolean);
            if (ids.length > 0) reqQuery = reqQuery.in('id', ids);
        }

        const [{ data: reqs, error: reqErr }, { data: budgets, error: budErr }, { data: catalogRows }] = await Promise.all([
            reqQuery,
            admin
                .from('property_monthly_requisition_budgets')
                .select('*')
                .eq('organization_id', organizationId)
                .eq('is_active', true),
            admin
                .from('procurement_catalog')
                .select('id, name, category')
                .eq('organization_id', organizationId)
                .eq('is_active', true),
        ]);

        if (reqErr) throw reqErr;
        if (budErr) throw budErr;

        const catalogCategoryMap = buildCatalogCategoryMap(catalogRows || []);
        const { rows, totals } = buildCumulativeSummary(reqs || [], budgets || [], targetMonth, targetYear, catalogCategoryMap);

        if (format === 'xlsx') {
            const monthName = MONTH_NAMES[targetMonth - 1] || 'Month';
            const buffer = await generateCumulativeApprovalWorkbook(rows, totals, {
                monthName,
                year: targetYear,
            });
            const filename = `Cumulative_Approval_Sheet_${monthName}_${targetYear}.xlsx`;
            return new NextResponse(new Uint8Array(buffer), {
                status: 200,
                headers: {
                    'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
                    'Content-Disposition': `attachment; filename="${filename}"`,
                },
            });
        }

        return NextResponse.json({
            rows,
            totals,
            month: targetMonth,
            year: targetYear,
        });
    } catch (err: any) {
        console.error('[Cumulative Summary Error]:', err);
        return NextResponse.json({ error: err.message || 'Internal server error' }, { status: 500 });
    }
}

export async function POST(request: NextRequest) {
    try {
        const body = await request.json();
        const { organization_id, rows = [], month, year } = body;
        if (!organization_id || !Array.isArray(rows)) {
            return NextResponse.json({ error: 'organization_id and rows are required' }, { status: 400 });
        }

        const caller = await resolveCaller(request);
        if (isCallerError(caller)) return caller;
        if (!(await isInternalOrgMember(caller, organization_id))) {
            return forbidden('Forbidden: no access to this organization');
        }

        const totals = rows.reduce(
            (acc: any, r: any) => ({
                beverage_pi: acc.beverage_pi + (Number(r.beverage_pi) || 0),
                beverage_variance: acc.beverage_variance + (Number(r.beverage_variance) || 0),
                beverage_budget: acc.beverage_budget + (Number(r.beverage_budget) || 0),
                hk_tissue_pi: acc.hk_tissue_pi + (Number(r.hk_tissue_pi) || 0),
                hk_tissue_variance: acc.hk_tissue_variance + (Number(r.hk_tissue_variance) || 0),
                hk_tissue_budget: acc.hk_tissue_budget + (Number(r.hk_tissue_budget) || 0),
            }),
            { beverage_pi: 0, beverage_variance: 0, beverage_budget: 0, hk_tissue_pi: 0, hk_tissue_variance: 0, hk_tissue_budget: 0 }
        );

        const targetMonth = Number(month) || (new Date().getMonth() + 1);
        const targetYear = Number(year) || new Date().getFullYear();
        const monthName = MONTH_NAMES[targetMonth - 1] || 'Month';
        const buffer = await generateCumulativeApprovalWorkbook(rows, totals, { monthName, year: targetYear });
        const filename = `Cumulative_Approval_Sheet_${monthName}_${targetYear}.xlsx`;

        return new NextResponse(new Uint8Array(buffer), {
            status: 200,
            headers: {
                'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
                'Content-Disposition': `attachment; filename="${filename}"`,
            },
        });
    } catch (err: any) {
        console.error('[Cumulative Summary POST Error]:', err);
        return NextResponse.json({ error: err.message || 'Internal server error' }, { status: 500 });
    }
}
