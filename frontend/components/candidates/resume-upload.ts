import { RESUME_TYPES } from '@/backend/lib/candidates/resume-pick';
import type { PreparedUpload, ResumeConfirmResponse } from '@/backend/lib/candidates/types';
import { api, type ApiFailure } from './api';

/** The file picker's filter: the types a resume can be (PDF and Word). */
export const RESUME_ACCEPT = Object.keys(RESUME_TYPES).join(',');

export async function sha256Hex(file: File): Promise<string> {
    const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
    return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}

/** PUT the bytes to a one-time upload link (the request supabase-js makes, by hand so the progress bar can move). */
export function putFile(
    signedUrl: string, file: File, contentType: string, onProgress: (sent: number) => void, register: (xhr: XMLHttpRequest | null) => void,
): Promise<'ok' | 'cancelled' | string> {
    return new Promise(resolve => {
        const xhr = new XMLHttpRequest();
        register(xhr);
        xhr.open('PUT', signedUrl);
        xhr.setRequestHeader('x-upsert', 'true');
        const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
        if (anon) { xhr.setRequestHeader('apikey', anon); xhr.setRequestHeader('Authorization', `Bearer ${anon}`); }
        xhr.upload.onprogress = e => { if (e.lengthComputable) onProgress(Math.min(e.loaded, file.size)); };
        xhr.onload = () => {
            register(null);
            resolve(xhr.status >= 200 && xhr.status < 300 ? 'ok'
                : xhr.status === 413 ? 'Larger than storage allows'
                : xhr.status === 415 ? 'Storage refused this file type'
                : `Upload failed (${xhr.status})`);
        };
        xhr.onerror = () => { register(null); resolve('The connection dropped'); };
        xhr.onabort = () => { register(null); resolve('cancelled'); };
        const body = new FormData();
        body.append('cacheControl', '3600');
        // The stored type comes from the extension (the server decided it); a laptop may report no type for .doc files.
        body.append('', new File([file], file.name, { type: contentType }));
        xhr.send(body);
    });
}

export type ResumeUpdate =
    | { ok: true; fileId: string; reused: boolean }
    | { ok: false; error: string; failure?: ApiFailure };

/**
 * Owner 2026-12-17: "Update resume" in a candidate's Resume tab. One file from the laptop becomes this person's newest
 * resume (it shows first) and refreshes their profile once it is read. Same path as the Resumes upload (prepare →
 * bytes to storage → confirm), with the candidate named at confirm so the file is never matched to someone else. A CV
 * already stored is not sent again: that copy is attached and refreshes the profile.
 */
export async function updateCandidateResume(orgId: string, candidateId: string, file: File, onProgress?: (sent: number) => void): Promise<ResumeUpdate> {
    let sha256: string;
    try { sha256 = await sha256Hex(file); } catch { return { ok: false, error: 'Could not read the file.' }; }
    const prepared = await api<{ files: PreparedUpload[] }>('/api/candidates/resumes', {
        json: { orgId, files: [{ index: 0, name: file.name, size: file.size, sha256, modifiedAt: new Date(file.lastModified).toISOString(), folder: '' }] },
    });
    if (!prepared.ok) return { ok: false, error: prepared.error, failure: prepared };
    const slot = prepared.data.files[0];
    if (!slot) return { ok: false, error: 'The upload was not accepted. Try again.' };
    if (slot.outcome === 'rejected') return { ok: false, error: slot.reason ?? 'This file cannot be used as a resume.' };
    if (slot.outcome === 'duplicate') {
        if (!slot.id) return { ok: false, error: 'This exact file was picked twice.' };
        const attached = await api<{ ok: true }>(`/api/candidates/resumes/${encodeURIComponent(slot.id)}`, { method: 'PATCH', json: { orgId, candidateId, refreshProfile: true } });
        if (!attached.ok) return { ok: false, error: attached.status === 404 ? 'This exact file is already stored but was set aside as not a resume.' : attached.error, failure: attached };
        return { ok: true, fileId: slot.id, reused: true };
    }
    if (!slot.signedUrl || !slot.id) return { ok: false, error: 'The upload was not accepted. Try again.' };
    let sent: string = 'The upload did not go through';
    for (let attempt = 1; attempt <= 3; attempt += 1) {
        sent = await putFile(slot.signedUrl, file, slot.contentType ?? file.type, bytes => onProgress?.(bytes), () => undefined);
        if (sent === 'ok' || sent === 'cancelled') break;
        await new Promise(r => setTimeout(r, 1000 * attempt));
    }
    if (sent !== 'ok') return { ok: false, error: sent === 'cancelled' ? 'The upload was cancelled.' : sent };
    const confirmed = await api<ResumeConfirmResponse>('/api/candidates/resumes/confirm', { json: { orgId, ids: [slot.id], candidateId, refreshProfile: true } });
    if (!confirmed.ok) return { ok: false, error: confirmed.error, failure: confirmed };
    if (!confirmed.data.ready.includes(slot.id)) return { ok: false, error: 'The file did not reach storage. Try again.' };
    return { ok: true, fileId: slot.id, reused: false };
}
