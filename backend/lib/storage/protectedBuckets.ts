// Relative import: AiSensyService loads this file lazily, and its node:test suite has no `@/` alias.
import { supabaseAdmin } from '../supabase/admin';

/**
 * Buckets whose files must not be readable by someone who is not signed in.
 *
 * These buckets are being switched from public to private (storage.buckets.public = false).
 * Code that touches their files therefore never relies on the public object URL:
 *   - the browser reads them through /api/storage/<bucket>/<path>, which checks the session
 *     and fetches with the service key (app/api/storage/[...path]/route.ts);
 *   - a link that leaves the app (WhatsApp media, a vendor e-mail) is a short-lived signed URL
 *     minted by signStorageUrl();
 *   - server code that needs the bytes (OCR) reads them with readStorageObject().
 *
 * All three work the same before and after the bucket is flipped, so deploying this code
 * changes nothing for users; flipping a bucket afterwards is one SQL line with a one-line undo.
 */
export const PROTECTED_BUCKETS: ReadonlySet<string> = new Set([
    'vendor-kyc',
    'payment_proofs',
    'procurement_quotations',
    'procurement_requisitions',
    'delivery-challans',
    'hr-ticket-attachments',
    'ppm-attachments',
    'visitor-photos',
    'guest-photos',
    'meter-readings',
    'feedback',
    'feedback-attachments',
]);

/** Seven days: long enough for WhatsApp to fetch media and for a recipient to open it later. */
export const OUTBOUND_SIGNED_URL_TTL_SECONDS = 7 * 24 * 3600;

const BUCKET_RE = /^[A-Za-z0-9._-]{1,100}$/;

export interface StorageRef {
    bucket: string;
    path: string;
}

function supabaseHost(): string | null {
    try {
        return process.env.NEXT_PUBLIC_SUPABASE_URL ? new URL(process.env.NEXT_PUBLIC_SUPABASE_URL).host : null;
    } catch {
        return null;
    }
}

function cleanRef(bucket: string, rawPath: string): StorageRef | null {
    let path: string;
    try {
        path = decodeURIComponent(rawPath.split(/[?#]/)[0]);
    } catch {
        return null;
    }
    if (!BUCKET_RE.test(bucket) || !path || path.startsWith('/') || path.includes('..') || path.includes('\\')) return null;
    return { bucket, path };
}

/**
 * Reads a bucket and object path out of any link this app stores for a file:
 *   https://<project>.supabase.co/storage/v1/object/{public|sign|authenticated}/<bucket>/<path>
 *   /api/storage/<bucket>/<path>   (relative proxy link, optionally with our own origin in front)
 * Returns null for anything else, including other hosts, so it is safe on untrusted input.
 */
export function parseStorageUrl(url: string | null | undefined): StorageRef | null {
    if (!url || typeof url !== 'string') return null;

    const proxy = url.match(/^(?:https?:\/\/[^/]+)?\/api\/storage\/([^/]+)\/(.+)$/);
    if (proxy) return cleanRef(proxy[1], proxy[2]);

    const direct = url.match(/^https?:\/\/([^/]+)\/storage\/v1\/object\/(?:public|sign|authenticated)\/([^/]+)\/(.+)$/);
    if (direct && direct[1] === supabaseHost()) return cleanRef(direct[2], direct[3]);

    return null;
}

export function isProtectedBucket(bucket: string): boolean {
    return PROTECTED_BUCKETS.has(bucket);
}

/**
 * Turns a stored file link into one that works for someone who cannot sign in
 * (WhatsApp's media fetcher, a vendor opening an e-mail):
 *   - a file in a protected bucket becomes a signed URL that expires after `ttlSeconds`;
 *   - a relative /api/storage link to a public bucket becomes its absolute public URL;
 *   - anything else is returned unchanged.
 * Never throws; on a signing failure it returns the original link.
 */
export async function signStorageUrl(url: string, ttlSeconds = OUTBOUND_SIGNED_URL_TTL_SECONDS): Promise<string> {
    const ref = parseStorageUrl(url);
    if (!ref) return url;

    if (!isProtectedBucket(ref.bucket)) {
        const base = (process.env.NEXT_PUBLIC_SUPABASE_URL || '').replace(/\/+$/, '');
        return url.startsWith('/api/storage/') && base
            ? `${base}/storage/v1/object/public/${ref.bucket}/${ref.path}`
            : url;
    }

    try {
        const { data, error } = await supabaseAdmin.storage.from(ref.bucket).createSignedUrl(ref.path, ttlSeconds);
        if (error || !data?.signedUrl) {
            console.error('[storage] sign failed:', ref.bucket, error?.message);
            return url;
        }
        return data.signedUrl;
    } catch (e) {
        console.error('[storage] sign threw:', ref.bucket, e);
        return url;
    }
}

/** Reads a stored file with the service key, whether its bucket is public or private. */
export async function readStorageObject(url: string): Promise<{ bytes: Buffer; contentType: string } | null> {
    const ref = parseStorageUrl(url);
    if (!ref) return null;
    try {
        const { data, error } = await supabaseAdmin.storage.from(ref.bucket).download(ref.path);
        if (error || !data) return null;
        return { bytes: Buffer.from(await data.arrayBuffer()), contentType: data.type || 'application/octet-stream' };
    } catch {
        return null;
    }
}
