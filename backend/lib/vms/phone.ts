/**
 * Phone helpers for the VMS. Mirrors public.vms_normalize_mobile() in
 * supabase/migrations/20261209200001_vms_p1_foundation.sql, so a profile found in
 * code and one created by the database trigger always agree on the key.
 */

/** '+91XXXXXXXXXX' for Indian mobiles, '+<digits>' for other international numbers, else null. */
export function normalizeMobile(raw: unknown): string | null {
    if (raw === null || raw === undefined) return null;
    let d = String(raw).replace(/\D/g, '');
    if (/^0[6-9]\d{9}$/.test(d)) d = d.slice(1);
    if (/^[6-9]\d{9}$/.test(d)) return `+91${d}`;
    if (/^91[6-9]\d{9}$/.test(d)) return `+${d}`;
    if (d.length >= 11 && d.length <= 15 && d[0] !== '0') return `+${d}`;
    return null;
}

/** '+91 •••••• 3210' — enough for a person to recognise their own number. */
export function maskMobile(e164: string | null | undefined): string {
    if (!e164) return '';
    const last = e164.slice(-4);
    return e164.startsWith('+91') ? `+91 ••••••${last}` : `••••${last}`;
}

/** 'r•••@gmail.com' */
export function maskEmail(email: string | null | undefined): string {
    if (!email) return '';
    const [user, domain] = email.split('@');
    if (!domain) return '';
    return `${user.slice(0, 1)}•••@${domain}`;
}

export function normalizeEmail(raw: unknown): string | null {
    const v = String(raw ?? '').trim().toLowerCase();
    return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v) && v.length <= 254 ? v : null;
}
