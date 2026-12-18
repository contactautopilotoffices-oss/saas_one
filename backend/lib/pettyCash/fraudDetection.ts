import { createHash } from 'node:crypto';
import { supabaseAdmin } from '@/backend/lib/supabase/admin';
import { EVIDENCE_BUCKET } from '@/backend/lib/pettyCash/evidence';

export function normalizeRef(ref: string | null | undefined): string {
    if (!ref) return '';
    // Strip non-alphanumeric, uppercase
    return ref.replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
}

export function damerauLevenshtein(a: string, b: string): number {
    const al = a.length;
    const bl = b.length;
    if (!al) return bl;
    if (!bl) return al;

    const matrix: number[][] = Array.from({ length: al + 1 }, () => Array(bl + 1).fill(0));

    for (let i = 0; i <= al; i++) matrix[i][0] = i;
    for (let j = 0; j <= bl; j++) matrix[0][j] = j;

    for (let i = 1; i <= al; i++) {
        for (let j = 1; j <= bl; j++) {
            const cost = a[i - 1] === b[j - 1] ? 0 : 1;
            matrix[i][j] = Math.min(
                matrix[i - 1][j] + 1, // deletion
                matrix[i][j - 1] + 1, // insertion
                matrix[i - 1][j - 1] + cost // substitution
            );

            // Transposition check
            if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
                matrix[i][j] = Math.min(matrix[i][j], matrix[i - 2][j - 2] + 1);
            }
        }
    }

    return matrix[al][bl];
}

export interface DuplicateCheckInput {
    organizationId: string;
    paymentRef?: string | null;
    paymentMode?: string | null;
    amount?: number | null;
    vendor?: string | null;
    expenseDate?: string | null;
    requestId?: string | null;
    fileHash?: string | null;
    excludeExpenseId?: string | null;
}

export interface DuplicateCheckResult {
    /** Hard block: exact UTR or exact receipt file already claimed. */
    isDuplicate: boolean;
    reason?: string;
    /** Soft signal for accounts to review; the expense is still saved. */
    warning?: string;
    matchedRef?: string;
    matchedExpenseId?: string;
    matchedRequestNo?: string;
    matchedAmount?: number;
    matchedDate?: string;
}

/**
 * Multi-layer fraud and duplicate prevention:
 * 1. Exact UTR / payment reference (block) and near-match UTR, e.g. transposed digits (warning)
 * 2. Identical transaction heuristic: same amount, vendor & date (warning; real claims look like this too)
 * 3. Exact file hash matching for receipt proofs (block)
 */
export async function detectDuplicateExpense(
    input: DuplicateCheckInput
): Promise<DuplicateCheckResult> {
    const { organizationId, paymentRef, paymentMode, amount, vendor, expenseDate, requestId, fileHash, excludeExpenseId } = input;

    // 1. Check duplicate receipt file hash if supplied
    if (fileHash) {
        const claimed = await findClaimedReceipt(organizationId, [fileHash], excludeExpenseId);
        if (claimed) return claimed;
    }

    // Fetch existing active expenses for this organization (excluding rejected and withdrawn)
    const { data: existingExpenses, error } = await supabaseAdmin
        .from('petty_cash_expenses')
        .select('id, request_id, expense_date, amount, vendor, payment_mode, payment_ref, request:petty_cash_requests(request_no)')
        .eq('organization_id', organizationId)
        .not('review_status', 'in', '(rejected,withdrawn)')
        .order('created_at', { ascending: false })
        .limit(300);

    if (error || !existingExpenses || existingExpenses.length === 0) {
        return { isDuplicate: false };
    }

    const filtered = excludeExpenseId
        ? existingExpenses.filter(e => e.id !== excludeExpenseId)
        : existingExpenses;

    const normInputRef = normalizeRef(paymentRef);
    const isNonCash = paymentMode !== 'Cash';

    // 2. Check UTR / Payment Reference Duplicate (Exact & Near Match)
    if (normInputRef && normInputRef.length >= 4 && isNonCash) {
        // An exact match anywhere must win over a near match found earlier in the list.
        let nearMatch: DuplicateCheckResult | null = null;
        for (const exp of filtered) {
            const expNormRef = normalizeRef(exp.payment_ref);
            // Cash rows carry placeholders ("NA", "cash"), not real references.
            if (exp.payment_mode === 'Cash' || !expNormRef || expNormRef.length < 4) continue;

            const reqNo = (exp.request as any)?.request_no || 'another request';

            // Exact match
            if (normInputRef === expNormRef) {
                return {
                    isDuplicate: true,
                    reason: `Duplicate payment reference: UTR '${paymentRef}' was already claimed on ${exp.expense_date} (${reqNo}) for ₹${exp.amount}.`,
                    matchedRef: exp.payment_ref,
                    matchedExpenseId: exp.id,
                    matchedRequestNo: reqNo,
                    matchedAmount: exp.amount,
                    matchedDate: exp.expense_date,
                };
            }

            // Near-match / Transposed digits check for 8+ digit UTRs (e.g. UPI 12-digit numbers)
            if (normInputRef.length >= 8 && expNormRef.length >= 8) {
                // If length is within 1 char difference
                if (Math.abs(normInputRef.length - expNormRef.length) <= 1) {
                    const dist = damerauLevenshtein(normInputRef, expNormRef);
                    // Damerau distance <= 1 means 1 transposed pair (e.g. 94 <-> 49) or 1 typo digit
                    // Distance <= 2 on 12-digit strings is also high-probability OCR typo
                    if (!nearMatch && (dist <= 1 || (normInputRef.length >= 10 && dist <= 2))) {
                        nearMatch = {
                            isDuplicate: false,
                            warning: `Suspicious duplicate reference: '${paymentRef}' is nearly identical (typo/transposed digits) to already claimed UTR '${exp.payment_ref}' (${reqNo}, ₹${exp.amount} on ${exp.expense_date}).`,
                            matchedRef: exp.payment_ref,
                            matchedExpenseId: exp.id,
                            matchedRequestNo: reqNo,
                            matchedAmount: exp.amount,
                            matchedDate: exp.expense_date,
                        };
                    }
                }
            }
        }
        if (nearMatch) return nearMatch;
    }

    // 3. Check Identical Transaction Heuristic
    // (Same amount, same expense date, and matching/empty vendor in the same request or organization)
    if (amount != null && amount > 0 && expenseDate) {
        const normVendor = (vendor || '').toLowerCase().trim();

        for (const exp of filtered) {
            const expNormVendor = (exp.vendor || '').toLowerCase().trim();
            const sameReq = requestId && exp.request_id === requestId;
            const sameDate = exp.expense_date === expenseDate;
            const sameAmount = Number(exp.amount) === Number(amount);

            if (sameAmount && sameDate) {
                const reqNo = (exp.request as any)?.request_no || 'another request';

                // If in the same request and same vendor or either has similar vendor
                const vendorMatch =
                    !normVendor ||
                    !expNormVendor ||
                    normVendor === expNormVendor ||
                    normVendor.includes(expNormVendor) ||
                    expNormVendor.includes(normVendor);

                if (sameReq && vendorMatch) {
                    return {
                        isDuplicate: false,
                        warning: `Possible duplicate: An identical expense of ₹${amount} for '${exp.vendor || 'Vendor'}' on ${expenseDate} is already logged in this request (${reqNo}).`,
                        matchedRef: exp.payment_ref,
                        matchedExpenseId: exp.id,
                        matchedRequestNo: reqNo,
                        matchedAmount: exp.amount,
                        matchedDate: exp.expense_date,
                    };
                }

                // If across different requests in the same org and vendor matches closely
                if (!sameReq && normVendor && expNormVendor && normVendor === expNormVendor) {
                    return {
                        isDuplicate: false,
                        warning: `Possible duplicate: Identical ₹${amount} payment to '${exp.vendor}' on ${expenseDate} was already claimed in ${reqNo}.`,
                        matchedRef: exp.payment_ref,
                        matchedExpenseId: exp.id,
                        matchedRequestNo: reqNo,
                        matchedAmount: exp.amount,
                        matchedDate: exp.expense_date,
                    };
                }
            }
        }
    }

    return { isDuplicate: false };
}

/**
 * A bill file may back only one live expense. Returns the block message when one of these uploads is already
 * attached to an expense that is not rejected or withdrawn, else null. Used when saving an expense and when a
 * bill is added later to a bill-pending expense.
 */
export async function findReusedReceipt(documents: unknown): Promise<string | null> {
    if (!Array.isArray(documents) || documents.length === 0) return null;
    const uploadIds = documents.map((d: { upload_id?: string } | null) => d?.upload_id).filter(Boolean) as string[];
    if (uploadIds.length === 0) return null;
    const { data: existingDoc } = await supabaseAdmin
        .from('petty_cash_documents')
        .select('id, upload_id, request_id, file_name, expense_id, request:petty_cash_requests(request_no)')
        .in('upload_id', uploadIds)
        .not('expense_id', 'is', null)
        .limit(1)
        .maybeSingle();
    if (!existingDoc?.expense_id) return null;
    const { data: docExpense } = await supabaseAdmin
        .from('petty_cash_expenses')
        .select('review_status')
        .eq('id', existingDoc.expense_id)
        .maybeSingle();
    if (!docExpense || ['rejected', 'withdrawn'].includes(docExpense.review_status)) return null;
    const reqNo = (existingDoc.request as { request_no?: string } | null)?.request_no || 'another request';
    return `Duplicate receipt file: '${existingDoc.file_name}' was already claimed for an expense in ${reqNo}. Reusing bills/receipts is blocked.`;
}

/**
 * The exact bill file (by its sha256) already backs a saved expense that is not rejected or withdrawn → block.
 * Only saved expenses count ('expense_recorded'); a scan that was never saved is not a claim.
 */
export async function findClaimedReceipt(organizationId: string, hashes: string[], excludeExpenseId?: string | null): Promise<DuplicateCheckResult | null> {
    type Row = { metadata: { expense_id?: string } | null; request: { request_no?: string } | { request_no?: string }[] | null };
    for (const hash of hashes) {
        const rows: Row[] = [];
        // file_hashes: what the save route records; file_hash: the older single-value form.
        for (const shape of [{ file_hashes: [hash] }, { file_hash: hash }]) {
            const { data } = await supabaseAdmin
                .from('petty_cash_activity')
                .select('metadata, request:petty_cash_requests(request_no)')
                .eq('organization_id', organizationId)
                .eq('action', 'expense_recorded')
                .contains('metadata', shape)
                .limit(20);
            rows.push(...((data || []) as Row[]));
        }
        const expenseIds = rows.map(r => r.metadata?.expense_id).filter((id): id is string => Boolean(id) && id !== excludeExpenseId);
        if (expenseIds.length === 0) continue;
        const { data: active } = await supabaseAdmin
            .from('petty_cash_expenses')
            .select('id, request:petty_cash_requests(request_no)')
            .in('id', expenseIds)
            .not('review_status', 'in', '(rejected,withdrawn)')
            .limit(1);
        if (active && active.length > 0) {
            const request = active[0].request as { request_no?: string } | { request_no?: string }[] | null;
            const reqNo = (Array.isArray(request) ? request[0]?.request_no : request?.request_no) || 'another request';
            return {
                isDuplicate: true,
                reason: `This exact receipt image was already claimed and saved in request ${reqNo}. Re-uploading duplicate receipts is prevented.`,
                matchedRequestNo: reqNo,
            };
        }
    }
    return null;
}

/**
 * sha256 of each attached file, read back from storage. The check must not depend on the bill scan having worked
 * (a failed scan, or a proof uploaded where nothing is scanned, used to skip it). A file that cannot be read is
 * left out: a storage hiccup must never stop someone saving an expense.
 */
export async function hashUploads(organizationId: string, documents: unknown): Promise<string[]> {
    if (!Array.isArray(documents) || documents.length === 0) return [];
    const uploadIds = documents.map((d: { upload_id?: string } | null) => d?.upload_id).filter((id): id is string => typeof id === 'string').slice(0, 10);
    if (uploadIds.length === 0) return [];
    try {
        const { data: uploads } = await supabaseAdmin
            .from('petty_cash_uploads')
            .select('storage_path')
            .eq('organization_id', organizationId)
            .in('id', uploadIds);
        const hashes = await Promise.all((uploads || []).map(async u => {
            try {
                const { data: blob } = await supabaseAdmin.storage.from(EVIDENCE_BUCKET).download(u.storage_path);
                return blob ? createHash('sha256').update(Buffer.from(await blob.arrayBuffer())).digest('hex') : null;
            } catch { return null; }
        }));
        return [...new Set(hashes.filter((h): h is string => Boolean(h)))];
    } catch (e) {
        console.warn('Receipt hashing warning:', e);
        return [];
    }
}

export interface BillScan { ref: string | null; amount: number | null; status: string | null }

/** What the bill scan read off these exact files (matched by file hash), newest scan per file. */
export async function scansOfFiles(requestId: string, hashes: string[]): Promise<BillScan[]> {
    if (hashes.length === 0) return [];
    const { data } = await supabaseAdmin
        .from('petty_cash_activity')
        .select('metadata')
        .eq('request_id', requestId)
        .eq('action', 'vision_ocr_scan')
        .order('created_at', { ascending: false })
        .limit(30);
    const seen = new Set<string>();
    const scans: BillScan[] = [];
    for (const row of data || []) {
        const m = (row.metadata || {}) as { file_hash?: string; extracted_ref?: string | null; extracted_amount?: number | null; extracted_status?: string | null };
        if (!m.file_hash || !hashes.includes(m.file_hash) || seen.has(m.file_hash)) continue;
        seen.add(m.file_hash);
        scans.push({ ref: m.extracted_ref || null, amount: typeof m.extracted_amount === 'number' ? m.extracted_amount : null, status: m.extracted_status || null });
    }
    return scans;
}

/** Records the attached files' hashes (and any note for Accounts) on the expense's own timeline entry. */
export async function recordReceiptHashes(requestId: string, expenseId: string, hashes: string[], note?: string | null): Promise<void> {
    if (hashes.length === 0 && !note) return;
    try {
        const { data: act } = await supabaseAdmin
            .from('petty_cash_activity')
            .select('id, remark, metadata')
            .eq('request_id', requestId)
            .eq('action', 'expense_recorded')
            .eq('metadata->>expense_id', expenseId)
            .limit(1)
            .maybeSingle();
        if (!act) return;
        const meta = (act.metadata || {}) as { file_hashes?: string[] };
        await supabaseAdmin
            .from('petty_cash_activity')
            .update({
                // A fuzzy fraud match is saved, not blocked; the remark shows it on the timeline accounts reviews.
                ...(note ? { remark: `${act.remark || ''} [Fraud Guard: ${note}]`.trim() } : {}),
                metadata: {
                    ...meta,
                    ...(hashes.length > 0 ? { file_hashes: [...new Set([...(Array.isArray(meta.file_hashes) ? meta.file_hashes : []), ...hashes])] } : {}),
                    ...(note ? { fraud_warning: note } : {}),
                },
            })
            .eq('id', act.id);
    } catch (e) {
        console.warn('Metadata linking warning:', e);
    }
}
