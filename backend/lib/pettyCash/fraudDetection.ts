import { supabaseAdmin } from '@/backend/lib/supabase/admin';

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
        // Check ONLY against ACTUALLY SAVED EXPENSES (action = 'expense_recorded').
        // Preliminary OCR scans must NEVER be treated as claimed expenses!
        const { data: actMatches } = await supabaseAdmin
            .from('petty_cash_activity')
            .select('request_id, metadata, request:petty_cash_requests(request_no)')
            .eq('organization_id', organizationId)
            .eq('action', 'expense_recorded')
            .limit(100);

        if (actMatches && actMatches.length > 0) {
            const hashMatches = actMatches.filter(a => {
                const meta = (a.metadata || {}) as any;
                const hashes: string[] = Array.isArray(meta.file_hashes) ? meta.file_hashes : [];
                if (meta.file_hash) hashes.push(meta.file_hash);
                return hashes.includes(fileHash);
            });

            if (hashMatches.length > 0) {
                // Verify whether the matching expense is still active (not withdrawn or rejected)
                const expenseIds = hashMatches.map(a => (a.metadata as any)?.expense_id).filter(Boolean);
                let isStillActive = true;
                let activeReqNo = '';

                if (expenseIds.length > 0) {
                    const { data: activeExpenses } = await supabaseAdmin
                        .from('petty_cash_expenses')
                        .select('id, request_id, review_status, request:petty_cash_requests(request_no)')
                        .in('id', expenseIds)
                        .not('review_status', 'in', '(rejected,withdrawn)');

                    if (!activeExpenses || activeExpenses.length === 0) {
                        // All prior claims using this receipt were withdrawn or rejected
                        isStillActive = false;
                    } else {
                        activeReqNo = (activeExpenses[0].request as any)?.request_no || 'another request';
                    }
                }

                if (isStillActive) {
                    const reqNo = activeReqNo || (hashMatches[0].request as any)?.request_no || 'another request';
                    return {
                        isDuplicate: true,
                        reason: `This exact receipt image was already claimed and saved in request ${reqNo}. Re-uploading duplicate receipts is prevented.`,
                        matchedRequestNo: reqNo,
                    };
                }
            }
        }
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
