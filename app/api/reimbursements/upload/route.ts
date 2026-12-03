import { NextRequest, NextResponse } from 'next/server';
import crypto from 'crypto';
import sharp from 'sharp';
import { supabaseAdmin } from '@/backend/lib/supabase/admin';
import {
    resolveReimbAccess,
    readOrgId,
    REIMB_BUCKET,
    ensureReimbBucket,
    signReimbBill,
} from '@/backend/lib/reimbursements/access';
import { visionExtract } from '@/backend/lib/ocr/vision';
import { rasterizePdf, type RasterPage } from '@/backend/lib/ocr/rasterize';
import { priceOf } from '@/backend/lib/council/llm';

const MAX_BYTES = 15 * 1024 * 1024;
const SUSPICIOUS_SOFTWARE_RE = /(photoshop|canva|illustrator|gimp|midjourney|chatgpt|dall-e|stable\s*diffusion|figma)/i;

const BILL_CHECK_INSTRUCTION = `You are a financial auditor AI verifying Indian expense bills, tax invoices, and UPI payment screenshots (PhonePe, Google Pay, Paytm, Bank slips).

Analyze the document and return ONLY a valid JSON object:
{
  "amount": number | null,
  "date": "YYYY-MM-DD" | null,
  "vendor": string | null,
  "payment_ref": string | null,
  "payment_status": "SUCCESS" | "FAILED" | "PENDING" | "UNKNOWN",
  "math_ok": boolean,
  "is_valid_bill": boolean,
  "suspicious_signs": string[],
  "confidence": number,
  "summary": string
}

RULES:
1. "amount": extract the final total paid amount (ignore account balance).
2. "date": format YYYY-MM-DD (assume 2026 if year omitted).
3. "math_ok": false if subtotal + tax/GST clearly does not equal total, else true.
4. "is_valid_bill": false if this is not a receipt/invoice/payment proof (e.g. random photo, blank page).
5. "suspicious_signs": list any signs of AI generation, editing, or tampering (e.g. garbled/nonsense text, misaligned/overwritten numbers, inconsistent fonts, impossible GSTIN). Return [] if none.
6. "confidence": 0 to 100.`;

export interface AiBillCheckResult {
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

export async function POST(request: NextRequest) {
    const access = await resolveReimbAccess(request, readOrgId(request));
    if (access instanceof NextResponse) return access;

    const form = await request.formData().catch(() => null);
    if (!form) return NextResponse.json({ error: 'Invalid form data' }, { status: 400 });

    const file = form.get('file');
    if (!file || typeof file === 'string') {
        return NextResponse.json({ error: 'File is required' }, { status: 400 });
    }
    if (file.size > MAX_BYTES) {
        return NextResponse.json({ error: 'File exceeds 15 MB limit' }, { status: 400 });
    }

    const expectedAmountRaw = form.get('expected_amount');
    const expectedAmount = expectedAmountRaw ? Number(expectedAmountRaw) : null;
    const expectedDate = typeof form.get('expected_date') === 'string' ? String(form.get('expected_date')).slice(0, 10) : null;

    await ensureReimbBucket();
    const safeName = (file.name || 'bill').replace(/[^\w.\-]+/g, '_');
    const storagePath = `${access.organizationId}/${access.user.id}/${Date.now()}_${safeName}`;
    const buffer = Buffer.from(await file.arrayBuffer());
    const fileHash = crypto.createHash('sha256').update(buffer).digest('hex');

    const { error: upErr } = await supabaseAdmin.storage
        .from(REIMB_BUCKET)
        .upload(storagePath, buffer, {
            contentType: file.type || 'application/octet-stream',
            upsert: false,
        });

    if (upErr) {
        return NextResponse.json({ error: upErr.message }, { status: 500 });
    }

    const signed_url = await signReimbBill(storagePath);

    // 1. Duplicate file hash check within the org
    const { data: dupRows } = await supabaseAdmin
        .from('reimbursement_items')
        .select('id, claim_id')
        .eq('organization_id', access.organizationId)
        .eq('bill_hash', fileHash)
        .limit(1);

    const flags: string[] = [];
    if (dupRows && dupRows.length > 0) {
        flags.push('Duplicate bill: this exact file was already uploaded in another claim');
    }

    // 2. Lightweight metadata/software tag check in raw file bytes
    const headLatin1 = buffer.subarray(0, Math.min(buffer.length, 65536)).toString('latin1');
    const swMatch = headLatin1.match(SUSPICIOUS_SOFTWARE_RE);
    if (swMatch) {
        flags.push(`Editing/design software tag detected in file metadata (${swMatch[1]})`);
    }

    // 3. Vision AI check (best-effort — never blocks upload if LLM is unavailable)
    let aiCheck: AiBillCheckResult = {
        status: flags.length ? 'suspicious' : 'skipped',
        extracted_amount: null,
        extracted_date: null,
        extracted_vendor: null,
        payment_ref: null,
        payment_status: 'UNKNOWN',
        math_ok: true,
        flags: [...flags],
        summary: flags[0] || 'AI check skipped',
        checked_at: new Date().toISOString(),
    };

    try {
        const isPdf = file.type === 'application/pdf' || safeName.toLowerCase().endsWith('.pdf');
        let pages: Pick<RasterPage, 'buffer' | 'mime'>[] = [];
        if (isPdf) {
            const rasterized = await rasterizePdf(buffer, { maxPages: 2 });
            pages = rasterized.pages.map((p) => ({ buffer: p.buffer, mime: p.mime }));
        } else {
            const imgBuf = await sharp(buffer)
                .resize(1600, 1600, { fit: 'inside', withoutEnlargement: true })
                .jpeg({ quality: 85 })
                .toBuffer();
            pages = [{ buffer: imgBuf, mime: 'image/jpeg' }];
        }

        if (pages.length > 0) {
            const vr = await visionExtract({
                pages,
                instruction: BILL_CHECK_INSTRUCTION,
                json: true,
                thinkingOff: false,
                maxTokens: 700,
            });

            if (vr.ok && vr.data) {
                const d = vr.data;
                const extAmt = typeof d.amount === 'number' ? d.amount : Number(d.amount) || null;
                const extDate = typeof d.date === 'string' ? d.date.slice(0, 10) : null;
                const extVendor = typeof d.vendor === 'string' ? d.vendor : null;
                const payStatus = typeof d.payment_status === 'string' ? d.payment_status : 'UNKNOWN';
                const mathOk = d.math_ok !== false;
                const isValidBill = d.is_valid_bill !== false;
                const suspiciousSigns = Array.isArray(d.suspicious_signs)
                    ? d.suspicious_signs.map((s) => String(s)).filter(Boolean)
                    : [];

                if (!isValidBill) flags.push('Image does not look like a valid bill or payment receipt');
                if (payStatus === 'FAILED') flags.push('Payment status on receipt is FAILED');
                if (!mathOk) flags.push('Bill subtotal/tax math does not add up');
                for (const s of suspiciousSigns) flags.push(`AI/Tamper check: ${s}`);

                if (expectedAmount && expectedAmount > 0 && extAmt !== null && Math.abs(extAmt - expectedAmount) > 2) {
                    flags.push(`Amount mismatch: bill shows Rs.${extAmt}, row has Rs.${expectedAmount}`);
                }
                if (expectedDate && extDate && expectedDate !== extDate) {
                    flags.push(`Date mismatch: bill shows ${extDate}, row has ${expectedDate}`);
                }

                const usage = vr.usage || { prompt: 0, completion: 0, total: 0 };
                const pricing = priceOf(vr.model);
                const costUsd = ((usage.prompt * pricing.input) + (usage.completion * pricing.output)) / 1_000_000;

                let status: AiBillCheckResult['status'] = 'verified';
                if (dupRows && dupRows.length > 0) status = 'duplicate';
                else if (!isValidBill || !mathOk || suspiciousSigns.length > 0 || swMatch) status = 'suspicious';
                else if (flags.length > 0) status = 'mismatch';

                aiCheck = {
                    status,
                    extracted_amount: extAmt,
                    extracted_date: extDate,
                    extracted_vendor: extVendor,
                    payment_ref: typeof d.payment_ref === 'string' ? d.payment_ref : null,
                    payment_status: payStatus,
                    math_ok: mathOk,
                    flags,
                    summary: typeof d.summary === 'string' ? d.summary : '',
                    model: vr.model,
                    tokens: usage.total,
                    cost_usd: Number(costUsd.toFixed(6)),
                    checked_at: new Date().toISOString(),
                };
            }
        }
    } catch (err) {
        console.warn('[reimbursement upload] AI bill check skipped:', err);
    }

    return NextResponse.json({
        file_url: storagePath,
        file_name: file.name || safeName,
        bill_hash: fileHash,
        signed_url,
        ai_check: aiCheck,
    });
}
