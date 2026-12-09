'use client';

/** Small fetch helpers for the VMS screens. */

const KIOSK_KEY = (propertyId: string) => `vms-kiosk-token:${propertyId}`;

/** The device token a paired kiosk tablet keeps (localStorage, this tablet only). */
export function getKioskToken(propertyId: string): string | null {
    if (typeof window === 'undefined') return null;
    try { return window.localStorage.getItem(KIOSK_KEY(propertyId)); } catch { return null; }
}
export function setKioskToken(propertyId: string, token: string | null) {
    try {
        if (token) window.localStorage.setItem(KIOSK_KEY(propertyId), token);
        else window.localStorage.removeItem(KIOSK_KEY(propertyId));
    } catch { /* private mode */ }
}
export function kioskHeaders(propertyId: string): Record<string, string> {
    const t = getKioskToken(propertyId);
    return t ? { 'x-vms-kiosk-token': t } : {};
}

export class ApiError extends Error {
    constructor(message: string, public status: number, public data: Record<string, unknown>) { super(message); }
}

export const errorText = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong');

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function api<T = any>(url: string, init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}): Promise<T> {
    const res = await fetch(url, {
        method: init.method || (init.body ? 'POST' : 'GET'),
        headers: { ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...(init.headers || {}) },
        body: init.body ? JSON.stringify(init.body) : undefined,
        cache: 'no-store',
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new ApiError(data?.error || `Request failed (${res.status})`, res.status, data);
    return data as T;
}

export const newIdempotencyKey = () =>
    (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`).replace(/[^A-Za-z0-9_-]/g, '');

export const fmtTime = (iso?: string | null) =>
    iso ? new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' }) : '—';
export const fmtDate = (d?: string | null) =>
    d ? new Date(d.length === 10 ? `${d}T00:00:00` : d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) : '—';

export const STATE_LABEL: Record<string, string> = {
    ARRIVED: 'Arrived', PENDING_VERIFICATION: 'Verifying', PENDING_APPROVAL: 'Waiting for approval', CHECKED_IN: 'Inside',
    CHECKED_OUT: 'Checked out', REJECTED: 'Rejected', CANCELLED: 'Cancelled', MANUALLY_CLOSED: 'Closed by staff',
    INVITED: 'Invited', REGISTRATION_COMPLETED: 'Registered', READY_FOR_ARRIVAL: 'Pass issued', EXPIRED: 'Expired',
};
