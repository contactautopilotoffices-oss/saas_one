/**
 * Aadhaar Secure QR (offline) check. Optional, voluntary, never the only way in.
 *
 * Secure QR format (UIDAI): the QR text is a big decimal number. As bytes it is
 * compressed data; once decompressed, text fields are separated by 0xFF, a JPEG2000
 * photo follows, and the last 256 bytes are an RSA-SHA256 signature by UIDAI over
 * everything before them.
 *
 * What we keep: the last 4 digits (as XXXX-XXXX-1234), the name on the card, whether
 * the signature is valid, and whether the name matches. Photo, address, date of birth
 * and the raw payload are dropped here and never stored or logged.
 *
 * The UIDAI public certificate must be downloaded by the operator from the UIDAI site
 * and supplied as PEM in VMS_UIDAI_CERT_PEM (or a file path in VMS_UIDAI_CERT_PATH).
 * Without it, a scan can only be recorded as "sighted", never "verified".
 */
import { createPublicKey, verify as cryptoVerify, type KeyObject } from 'crypto';
import { readFileSync } from 'fs';
import { unzipSync } from 'zlib';

export interface AadhaarQrResult {
    kind: 'secure_qr' | 'old_xml_qr';
    last4: string;
    maskedRef: string;
    nameOnCard: string;
    /** true = UIDAI signature checked and valid; false = checked and invalid; null = could not check. */
    signatureValid: boolean | null;
}

export class AadhaarQrError extends Error {}

const SIG_LEN = 256;
const MAX_QR_CHARS = 10_000;

/** Decimal string -> bytes (big-endian). */
function decimalToBytes(text: string): Buffer {
    let hex = BigInt(text).toString(16);
    if (hex.length % 2) hex = `0${hex}`;
    return Buffer.from(hex, 'hex');
}

function fieldsOf(data: Buffer, count: number): string[] {
    const out: string[] = [];
    let start = 0;
    for (let i = 0; i < data.length && out.length < count; i++) {
        if (data[i] === 0xff) {
            out.push(data.subarray(start, i).toString('latin1'));
            start = i + 1;
        }
    }
    return out;
}

let cachedKey: KeyObject | null | undefined;
export function uidaiKey(): KeyObject | null {
    if (cachedKey !== undefined) return cachedKey;
    try {
        const pem = process.env.VMS_UIDAI_CERT_PEM
            || (process.env.VMS_UIDAI_CERT_PATH ? readFileSync(process.env.VMS_UIDAI_CERT_PATH, 'utf8') : '');
        cachedKey = pem ? createPublicKey(pem.replace(/\\n/g, '\n')) : null;
    } catch {
        console.warn('[vms] UIDAI certificate could not be loaded; Aadhaar QR scans will be recorded as sighted only.');
        cachedKey = null;
    }
    return cachedKey;
}

/** Old (pre-2018) Aadhaar QR: plain XML, no signature. Only the last 4 digits are kept. */
function parseOldXml(text: string): AadhaarQrResult {
    const uid = /uid="(\d{12})"/.exec(text)?.[1];
    const name = /name="([^"]{1,120})"/.exec(text)?.[1] ?? '';
    if (!uid) throw new AadhaarQrError('This QR does not look like an Aadhaar QR.');
    const last4 = uid.slice(-4);
    return { kind: 'old_xml_qr', last4, maskedRef: `XXXX-XXXX-${last4}`, nameOnCard: name.trim(), signatureValid: null };
}

/**
 * Parse and (if a key is available) verify a scanned Aadhaar QR.
 * `key` is for tests; production uses the UIDAI certificate from env.
 */
export function readAadhaarQr(raw: string, key: KeyObject | null = uidaiKey()): AadhaarQrResult {
    const text = String(raw || '').trim();
    if (!text || text.length > MAX_QR_CHARS) throw new AadhaarQrError('Empty or oversized QR.');
    if (text.startsWith('<') || text.includes('PrintLetterBarcodeData')) return parseOldXml(text);
    if (!/^\d{100,}$/.test(text)) throw new AadhaarQrError('This QR does not look like an Aadhaar Secure QR.');

    let data: Buffer;
    try {
        data = unzipSync(decimalToBytes(text));
    } catch {
        throw new AadhaarQrError('The QR could not be decoded. Ask the visitor to show the card again.');
    }
    if (data.length <= SIG_LEN + 20) throw new AadhaarQrError('The QR is incomplete.');

    // V2+ starts with a version field ("V2", "V3"...); V1 starts with the email/mobile indicator.
    const head = fieldsOf(data, 6);
    const offset = /^V\d+$/.test(head[0] ?? '') ? 1 : 0;
    const referenceId = head[offset + 1] ?? '';
    const name = head[offset + 2] ?? '';
    const last4 = referenceId.slice(0, 4);
    if (!/^\d{4}$/.test(last4)) throw new AadhaarQrError('The QR reference is not valid.');

    let signatureValid: boolean | null = null;
    if (key) {
        const signed = data.subarray(0, data.length - SIG_LEN);
        const signature = data.subarray(data.length - SIG_LEN);
        try {
            signatureValid = cryptoVerify('sha256', signed, key, signature);
        } catch {
            signatureValid = false;
        }
    }
    return { kind: 'secure_qr', last4, maskedRef: `XXXX-XXXX-${last4}`, nameOnCard: name.trim(), signatureValid };
}

const tokens = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^a-z\s]/g, ' ').split(/\s+/).filter(Boolean);

/** Compare the name typed at reception with the name on the card. */
export function nameMatch(typed: string, onCard: string): 'match' | 'partial' | 'mismatch' {
    const a = tokens(typed);
    const b = tokens(onCard);
    if (!a.length || !b.length) return 'mismatch';
    const same = (x: string, y: string) => x === y || (x.length === 1 && y.startsWith(x)) || (y.length === 1 && x.startsWith(y));
    const common = a.filter(x => b.some(y => same(x, y))).length;
    if (common === Math.min(a.length, b.length) && common >= 1) return a.length === b.length || common >= 2 ? 'match' : 'partial';
    return common > 0 ? 'partial' : 'mismatch';
}

/** The verification row to store: only masked and derived values. */
export function verificationRecord(result: AadhaarQrResult, typedName: string) {
    const match = nameMatch(typedName, result.nameOnCard);
    const method = result.kind === 'secure_qr' && result.signatureValid !== null ? 'aadhaar_secure_qr' : 'aadhaar_sighted';
    const outcome = result.signatureValid === false ? 'failed'
        : method === 'aadhaar_secure_qr' && result.signatureValid ? 'verified'
        : 'sighted';
    return {
        method,
        result: outcome,
        masked_ref: result.maskedRef,
        verified_name: result.nameOnCard.slice(0, 120) || null,
        name_match: match === 'mismatch' ? false : match === 'match' ? true : null,
        name_match_level: match,
        signature_valid: result.signatureValid,
    };
}
