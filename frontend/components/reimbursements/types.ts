export interface ReimbColumnDef {
    key: string;
    label: string;
    type: 'date' | 'text' | 'number' | 'select' | 'file';
    enabled: boolean;
    required?: boolean;
    system?: boolean;
    options?: string[];
}

export interface CustomColumnDef {
    key: string;
    label: string;
    type: 'text' | 'number' | 'date';
}

export interface CostMappingRule {
    id: string;
    category: string;
    property_name?: string;
    cost_center: string;
    gl_code: string;
    department?: string;
}

export interface AiBillCheck {
    status: 'verified' | 'mismatch' | 'suspicious' | 'duplicate' | 'skipped';
    extracted_amount: number | null;
    extracted_date: string | null;
    extracted_vendor: string | null;
    payment_ref: string | null;
    payment_status: string;
    math_ok: boolean;
    flags: string[];
    summary: string;
    model?: string;
    tokens?: number;
    cost_usd?: number;
    checked_at: string;
}

export interface ReimbSettings {
    organization_id: string;
    categories: string[];
    payment_modes: string[];
    bill_required_above: number;
    allow_custom_columns: boolean;
    cost_mappings: CostMappingRule[];
    columns: ReimbColumnDef[];
}

export interface ReimbItem {
    id?: string;
    row_order?: number;
    expense_date: string;
    category: string;
    description: string;
    property_name: string;
    payment_mode: string;
    amount: number | string;
    bill_url?: string | null;
    bill_name?: string | null;
    bill_hash?: string | null;
    ai_check?: AiBillCheck | null;
    cost_center?: string | null;
    gl_code?: string | null;
    signed_url?: string | null;
    custom_fields: Record<string, string>;
    status?: 'pending' | 'approved' | 'bill_requested' | 'rejected' | 'paid';
    manager_note?: string | null;
}

export interface ReimbClaim {
    id: string;
    organization_id: string;
    claim_number: string;
    title: string;
    employee_id: string;
    manager_id: string;
    custom_columns: CustomColumnDef[];
    status: 'draft' | 'submitted' | 'in_review' | 'approved' | 'partially_approved' | 'rejected' | 'paid';
    total_claimed: number;
    total_approved: number;
    submitted_at: string | null;
    reviewed_at: string | null;
    paid_at: string | null;
    utr_number: string | null;
    payment_date: string | null;
    accounts_note: string | null;
    created_at: string;
    employee?: { id: string; full_name?: string; email?: string } | null;
    manager?: { id: string; full_name?: string; email?: string } | null;
}

export interface OrgMember {
    id: string;
    full_name: string;
    email: string;
    role: string;
}

export const CLAIM_STATUS_META: Record<string, { label: string; cls: string }> = {
    draft: { label: 'Draft', cls: 'bg-slate-100 text-slate-700 border-slate-200' },
    submitted: { label: 'Submitted', cls: 'bg-blue-50 text-blue-700 border-blue-200' },
    in_review: { label: 'In Review', cls: 'bg-amber-50 text-amber-700 border-amber-200' },
    approved: { label: 'Approved', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
    partially_approved: { label: 'Partially Approved', cls: 'bg-teal-50 text-teal-700 border-teal-200' },
    rejected: { label: 'Rejected', cls: 'bg-red-50 text-red-700 border-red-200' },
    paid: { label: 'Paid', cls: 'bg-emerald-100 text-emerald-800 border-emerald-300' },
};

export const ITEM_STATUS_META: Record<string, { label: string; cls: string }> = {
    pending: { label: 'Pending', cls: 'bg-slate-100 text-slate-700 border-slate-200' },
    approved: { label: 'Approved', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
    bill_requested: { label: 'Bill Requested', cls: 'bg-amber-50 text-amber-700 border-amber-200' },
    rejected: { label: 'Rejected', cls: 'bg-red-50 text-red-700 border-red-200' },
    paid: { label: 'Paid', cls: 'bg-emerald-100 text-emerald-800 border-emerald-300' },
};

export const AI_CHECK_META: Record<string, { label: string; cls: string }> = {
    verified: { label: 'AI Verified', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
    mismatch: { label: 'AI Mismatch', cls: 'bg-amber-50 text-amber-700 border-amber-200' },
    suspicious: { label: 'Suspicious / Edited?', cls: 'bg-red-50 text-red-700 border-red-200' },
    duplicate: { label: 'Duplicate Bill', cls: 'bg-red-50 text-red-700 border-red-200' },
    skipped: { label: 'Unchecked', cls: 'bg-slate-100 text-slate-600 border-slate-200' },
};

export function inr(val: number | string | null | undefined): string {
    const n = Number(val ?? 0);
    return `₹${n.toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
}

export function resolveCostMapping(
    category: string,
    propertyName: string | null | undefined,
    mappings: CostMappingRule[],
): { cost_center: string | null; gl_code: string | null } {
    if (!mappings.length) return { cost_center: null, gl_code: null };
    const cat = category.trim().toLowerCase();
    const prop = (propertyName || '').trim().toLowerCase();

    const exact = mappings.find(
        (m) => m.category.trim().toLowerCase() === cat && m.property_name && m.property_name.trim().toLowerCase() === prop,
    );
    const fallback = mappings.find(
        (m) => m.category.trim().toLowerCase() === cat && (!m.property_name || !m.property_name.trim()),
    );
    const match = exact || fallback;
    return match ? { cost_center: match.cost_center || null, gl_code: match.gl_code || null } : { cost_center: null, gl_code: null };
}

export function normalizePasteDate(raw: string): string {
    const s = raw.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
    const dmy = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
    if (dmy) return `${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`;
    return s;
}

/**
 * Applies a 2D clipboard paste (TSV from Excel/Sheets or single-column multi-line)
 * starting at (startRow, startColIdx) across `colKeys`. Auto-appends rows as needed.
 */
export function applyExcelGridPaste(
    existing: ReimbItem[],
    startRow: number,
    colKeys: string[],
    startColIdx: number,
    rawText: string,
    createEmptyRow: () => ReimbItem,
): ReimbItem[] {
    const cleanLines = rawText.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
    if (cleanLines.length > 1 && cleanLines[cleanLines.length - 1] === '') cleanLines.pop();
    const grid = cleanLines.map((l) => l.split('\t'));
    if (grid.length === 0) return existing;

    const next = existing.map((r) => ({ ...r, custom_fields: { ...(r.custom_fields || {}) } }));
    while (next.length < startRow + grid.length) {
        next.push(createEmptyRow());
    }

    for (let rOff = 0; rOff < grid.length; rOff++) {
        const row = next[startRow + rOff];
        const cells = grid[rOff];
        for (let cOff = 0; cOff < cells.length; cOff++) {
            const targetKey = colKeys[startColIdx + cOff];
            if (!targetKey) continue;
            const val = cells[cOff].trim();
            if (targetKey === 'expense_date') row.expense_date = normalizePasteDate(val);
            else if (targetKey === 'category') row.category = val || row.category;
            else if (targetKey === 'description') row.description = val;
            else if (targetKey === 'property_name') row.property_name = val;
            else if (targetKey === 'payment_mode') row.payment_mode = val || row.payment_mode;
            else if (targetKey === 'amount') {
                const num = Number(val.replace(/[₹,\s]/g, ''));
                row.amount = Number.isFinite(num) && num > 0 ? num : val;
            } else {
                row.custom_fields[targetKey] = val;
            }
        }
    }
    return next;
}

export function guessCategory(desc: string, categories: string[]): string {
    const d = desc.toLowerCase();
    const pick = (name: string) => categories.find((c) => c.toLowerCase().includes(name)) || categories[0] || 'Misc';
    if (/(swiggy|zomato|dinner|lunch|breakfast|snack|cafitaria|cafe|coffee|haldiram|bikanervala|nazeer|food|blink)/.test(d)) {
        return pick('food');
    }
    if (/(travel|flight|ixigo|airport|hotel to site|site to hotel|metro|cab|uber|ola|auto)/.test(d)) {
        return pick('travel');
    }
    if (/(stay|makemytrip|saltstayz|hotel|oyo|lodg)/.test(d)) {
        return pick('stay');
    }
    if (/(laundry)/.test(d)) {
        return pick('laundry');
    }
    if (/(vendor|material|electrical|hardware|site)/.test(d)) {
        return pick('site');
    }
    return categories[categories.length - 1] || 'Misc';
}

function splitDelimitedLine(line: string, sep: string): string[] {
    if (sep === '\t') return line.split('\t').map((s) => s.trim());
    const out: string[] = [];
    let cur = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (ch === '"') {
            inQuotes = !inQuotes;
        } else if (ch === ',' && !inQuotes) {
            out.push(cur.trim());
            cur = '';
        } else {
            cur += ch;
        }
    }
    out.push(cur.trim());
    return out;
}

function normalizeDate(raw: string): string {
    const s = raw.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
    const dmy = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
    if (dmy) return `${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`;
    return '';
}

/**
 * Parses pasted Excel/TSV or uploaded bank/card CSV (including Transaction History exports).
 */
export function parseTabularExpenseText(text: string, categories: string[]): ReimbItem[] {
    const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
    if (lines.length === 0) return [];
    const sep = lines.some((l) => l.includes('\t')) ? '\t' : ',';

    // Locate header row if present (e.g. "Date,Description,Type,Amount Spent (Rs.),Payment Mode")
    let headerIdx = -1;
    let colIdx = { date: 0, desc: 1, type: -1, amount: 2, mode: 3, category: -1, site: -1 };

    for (let i = 0; i < Math.min(lines.length, 15); i++) {
        const cells = splitDelimitedLine(lines[i], sep).map((c) => c.toLowerCase());
        const dIdx = cells.findIndex((c) => c === 'date' || c.includes('expense date'));
        const descIdx = cells.findIndex((c) => c.includes('description') || c.includes('particular') || c.includes('remark'));
        const amtIdx = cells.findIndex((c) => c.includes('amount'));
        if (dIdx !== -1 && (descIdx !== -1 || amtIdx !== -1)) {
            headerIdx = i;
            colIdx = {
                date: dIdx,
                desc: descIdx !== -1 ? descIdx : 1,
                type: cells.findIndex((c) => c === 'type'),
                amount: amtIdx !== -1 ? amtIdx : 2,
                mode: cells.findIndex((c) => c.includes('mode') || c.includes('payment')),
                category: cells.findIndex((c) => c.includes('category')),
                site: cells.findIndex((c) => c.includes('property') || c.includes('site')),
            };
            break;
        }
    }

    const start = headerIdx >= 0 ? headerIdx + 1 : 0;
    const items: ReimbItem[] = [];
    for (let i = start; i < lines.length; i++) {
        const cells = splitDelimitedLine(lines[i], sep);
        const date = normalizeDate(cells[colIdx.date] || '');
        const desc = (cells[colIdx.desc] || '').trim();
        const typeVal = colIdx.type >= 0 ? (cells[colIdx.type] || '').toLowerCase() : '';
        if (typeVal === 'credit') continue; // skip credits in bank statements

        const rawAmt = (cells[colIdx.amount] || '').replace(/[₹,\s]/g, '');
        const amount = Number(rawAmt);
        if (!date || !desc || !Number.isFinite(amount) || amount <= 0) continue;

        const mode = colIdx.mode >= 0 && cells[colIdx.mode] ? cells[colIdx.mode] : 'UPI';
        const cat = colIdx.category >= 0 && cells[colIdx.category]
            ? cells[colIdx.category]
            : guessCategory(desc, categories);
        const site = colIdx.site >= 0 ? (cells[colIdx.site] || '') : '';

        items.push({
            expense_date: date,
            category: cat,
            description: desc,
            property_name: site,
            payment_mode: mode,
            amount,
            bill_url: null,
            bill_name: null,
            custom_fields: {},
        });
    }
    return items;
}
