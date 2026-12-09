/** Small helpers shared by the VMS route handlers. */
import { NextResponse } from 'next/server';
import { VisitError } from './visits';
import { jsonError } from './context';

/** A row from an untyped Supabase query. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Row = Record<string, any>;

export type PropertyParams = { params: Promise<{ propertyId: string }> };

export async function readJson(request: Request): Promise<Row> {
    try {
        const body = await request.json();
        return body && typeof body === 'object' && !Array.isArray(body) ? body : {};
    } catch {
        return {};
    }
}

/** Idempotency key from the header or body; only safe characters, 8–80 long. */
export function idempotencyKey(request: Request, body: Row): string | null {
    const raw = request.headers.get('idempotency-key') || body.idempotency_key || '';
    return /^[A-Za-z0-9_-]{8,80}$/.test(String(raw)) ? String(raw) : null;
}

export const text = (v: unknown, max: number): string | null => {
    const s = String(v ?? '').replace(/[\u0000-\u001f]/g, ' ').trim();
    return s ? s.slice(0, max) : null;
};

/** Turn known errors into clean responses; log and hide everything else. */
export function handleError(e: unknown, where: string): NextResponse {
    if (e instanceof VisitError) return jsonError(e.message, e.status, { code: e.code });
    console.error(`[vms] ${where}:`, e instanceof Error ? e.message : e);
    return jsonError('Something went wrong. Please try again.', 500);
}

export function startOfTodayIST(): string {
    const now = new Date();
    const ist = new Date(now.getTime() + 5.5 * 3600_000);
    ist.setUTCHours(0, 0, 0, 0);
    return new Date(ist.getTime() - 5.5 * 3600_000).toISOString();
}

export function todayIST(): string {
    return new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
}
