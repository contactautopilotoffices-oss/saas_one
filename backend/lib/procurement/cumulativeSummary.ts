/**
 * Pure helper to build the Cumulative Budget vs PI Approval Summary Sheet
 * (Beverage vs HK + Tissue) from monthly requisitions and month-wise budgets.
 */

export interface CumulativeSummaryRow {
    requisition_id: string | null;
    property_id: string;
    floor_tag: string;
    site_name: string;
    status: string | null;
    beverage_pi: number;
    beverage_variance: number;
    beverage_budget: number;
    beverage_remark: 'Underbudget' | 'Overbudget' | '';
    hk_tissue_pi: number;
    hk_tissue_variance: number;
    hk_tissue_budget: number;
    hk_tissue_remark: 'Underbudget' | 'Overbudget' | '';
}

export interface CumulativeSummaryTotals {
    beverage_pi: number;
    beverage_variance: number;
    beverage_budget: number;
    hk_tissue_pi: number;
    hk_tissue_variance: number;
    hk_tissue_budget: number;
}

const isBeverageCategory = (cat?: string | null): boolean => {
    const c = (cat || '').toLowerCase();
    return c.includes('beverage') || c.includes('tea') || c.includes('coffee') || c.includes('ccd');
};

function parseRequisitionItems(req: any): { items: any[]; totalEstimated: number } {
    let items: any[] = Array.isArray(req.items) ? req.items : [];
    let totalEstimated = Number(req.total_estimated_amount) || 0;
    if (req.notes && typeof req.notes === 'string' && req.notes.trim().startsWith('{')) {
        try {
            const parsed = JSON.parse(req.notes);
            if (!items.length && Array.isArray(parsed.items)) items = parsed.items;
            if (!totalEstimated && parsed.total_estimated_amount) {
                totalEstimated = Number(parsed.total_estimated_amount) || 0;
            }
        } catch {
            // plain text notes
        }
    }
    return { items, totalEstimated };
}

function resolveBudgetForSite(
    budgets: any[],
    propertyId: string,
    floorTag: string,
    targetYear: number,
    targetMonth: number
): any | null {
    const active = budgets.filter(b => b.property_id === propertyId && b.is_active !== false);
    if (!active.length) return null;

    const exact = active.filter(b => b.budget_year === targetYear && b.budget_month === targetMonth);
    const fallback = active.filter(b => (b.budget_year ?? 0) === 0 && (b.budget_month ?? 0) === 0);
    const pool = exact.length > 0 ? exact : fallback.length > 0 ? fallback : active;

    const ftLower = (floorTag || 'All Floors').toLowerCase();
    return (
        pool.find(b => (b.floor_tag || 'All Floors').toLowerCase() === ftLower) ||
        pool.find(b => (b.floor_tag || 'All Floors').toLowerCase() === 'all floors') ||
        pool[0] ||
        null
    );
}

export function buildCatalogCategoryMap(
    catalogRows: Array<{ id?: string; name?: string | null; category?: string | null }>
): Map<string, string> {
    const map = new Map<string, string>();
    for (const row of catalogRows || []) {
        const cat = (row.category || '').trim();
        if (!cat) continue;
        if (row.id) map.set(row.id, cat);
        const key = (row.name || '').toLowerCase().trim();
        if (key) map.set(key, cat);
    }
    return map;
}

export function buildCumulativeSummary(
    requisitions: any[],
    budgets: any[],
    targetMonth: number,
    targetYear: number,
    catalogCategoryMap?: Map<string, string>
): { rows: CumulativeSummaryRow[]; totals: CumulativeSummaryTotals } {
    const rows: CumulativeSummaryRow[] = [];

    for (const req of requisitions) {
        const floorTag = req.floor_tag || 'All Floors';
        const budget = resolveBudgetForSite(budgets, req.property_id, floorTag, targetYear, targetMonth);

        const { items, totalEstimated } = parseRequisitionItems(req);
        let bevPi = 0;
        let hkPi = 0;

        for (const item of items) {
            const qty = Number(item.requested_qty ?? item.qty ?? 0) || 0;
            const unitPrice = Number(item.unit_price ?? 0) || 0;
            const lineTotal = Number(item.total_price) || (qty * unitPrice);
            const liveCategory =
                (item.catalog_id && catalogCategoryMap?.get(item.catalog_id)) ||
                catalogCategoryMap?.get((item.name || item.item_name || '').toLowerCase().trim()) ||
                item.category;
            if (isBeverageCategory(liveCategory)) {
                bevPi += lineTotal;
            } else {
                hkPi += lineTotal;
            }
        }

        // If item-level pricing wasn't populated, fall back to totalEstimated under HK+Tissue
        if (bevPi === 0 && hkPi === 0 && totalEstimated > 0) {
            hkPi = totalEstimated;
        }

        bevPi = Math.round(bevPi);
        hkPi = Math.round(hkPi);

        const bevBudget = Math.round(Number(budget?.beverage_budget) || 0);
        const hkBudget = Math.round(Number(budget?.hk_budget) || 0);
        const bevVar = bevBudget - bevPi;
        const hkVar = hkBudget - hkPi;

        const propName = req.property?.name || budget?.site_name || 'Site';
        const siteLabel =
            budget?.site_name ||
            (floorTag && floorTag !== 'All Floors' ? `${propName} (${floorTag})` : propName);

        rows.push({
            requisition_id: req.id || null,
            property_id: req.property_id,
            floor_tag: floorTag,
            site_name: siteLabel,
            status: req.status || null,
            beverage_pi: bevPi,
            beverage_variance: bevVar,
            beverage_budget: bevBudget,
            beverage_remark: bevBudget > 0 || bevPi > 0 ? (bevVar >= 0 ? 'Underbudget' : 'Overbudget') : '',
            hk_tissue_pi: hkPi,
            hk_tissue_variance: hkVar,
            hk_tissue_budget: hkBudget,
            hk_tissue_remark: hkBudget > 0 || hkPi > 0 ? (hkVar >= 0 ? 'Underbudget' : 'Overbudget') : '',
        });
    }

    const totals = rows.reduce<CumulativeSummaryTotals>(
        (acc, r) => ({
            beverage_pi: acc.beverage_pi + r.beverage_pi,
            beverage_variance: acc.beverage_variance + r.beverage_variance,
            beverage_budget: acc.beverage_budget + r.beverage_budget,
            hk_tissue_pi: acc.hk_tissue_pi + r.hk_tissue_pi,
            hk_tissue_variance: acc.hk_tissue_variance + r.hk_tissue_variance,
            hk_tissue_budget: acc.hk_tissue_budget + r.hk_tissue_budget,
        }),
        {
            beverage_pi: 0,
            beverage_variance: 0,
            beverage_budget: 0,
            hk_tissue_pi: 0,
            hk_tissue_variance: 0,
            hk_tissue_budget: 0,
        }
    );

    return { rows, totals };
}
