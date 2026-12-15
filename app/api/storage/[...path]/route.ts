import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/frontend/utils/supabase/server';
import { supabaseAdmin } from '@/backend/lib/supabase/admin';
import { isProtectedBucket } from '@/backend/lib/storage/protectedBuckets';

export const dynamic = 'force-dynamic';

const BUCKET_RE = /^[A-Za-z0-9._-]{1,100}$/;

/** Signed-in user from the web session cookie, or from a mobile `Authorization: Bearer` token. */
async function isSignedIn(request: NextRequest): Promise<boolean> {
    const auth = request.headers.get('authorization') || '';
    const token = auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : '';
    if (token) {
        const { data } = await supabaseAdmin.auth.getUser(token);
        if (data?.user) return true;
    }
    try {
        const supabase = await createClient();
        const { data: { user } } = await supabase.auth.getUser();
        return !!user;
    } catch {
        return false;
    }
}

export async function GET(
    request: NextRequest,
    context: { params: Promise<{ path: string[] }> }
) {
    try {
        const { path } = await context.params;
        if (!path || path.length < 2) {
            return new NextResponse('Invalid storage path', { status: 400 });
        }

        const bucket = path[0];
        const objectPath = path.slice(1).join('/');
        if (!BUCKET_RE.test(bucket) || objectPath.includes('..')) {
            return new NextResponse('Invalid storage path', { status: 400 });
        }

        const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://xvucakstcmtfoanmgcql.supabase.co';
        const rangeHeader = request.headers.get('range');

        // Protected buckets (see backend/lib/storage/protectedBuckets.ts): a signed-in caller is
        // served with the service key, which works whether the bucket is public or private.
        // Anyone else falls through to the public URL below: while the bucket is still public
        // that behaves exactly as before, and once it is private the public URL is refused.
        const protectedBucket = isProtectedBucket(bucket);
        const signedIn = protectedBucket ? await isSignedIn(request) : false;
        const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

        const useServiceKey = protectedBucket && signedIn && !!serviceKey;
        const targetUrl = useServiceKey
            ? `${supabaseUrl}/storage/v1/object/authenticated/${bucket}/${objectPath}`
            : `${supabaseUrl}/storage/v1/object/public/${bucket}/${objectPath}`;

        const upstreamRes = await fetch(targetUrl, {
            headers: {
                // Forward range headers if client is seeking in audio/video
                ...(rangeHeader ? { range: rangeHeader } : {}),
                ...(useServiceKey ? { apikey: serviceKey!, Authorization: `Bearer ${serviceKey}` } : {}),
            },
        });

        if (!upstreamRes.ok) {
            if (protectedBucket && !signedIn) {
                return new NextResponse('Sign in to view this file', { status: 401 });
            }
            return new NextResponse('File not found or inaccessible', { status: upstreamRes.status });
        }

        const contentType = upstreamRes.headers.get('content-type') || 'application/octet-stream';
        const contentLength = upstreamRes.headers.get('content-length');
        const contentRange = upstreamRes.headers.get('content-range');

        const headers = new Headers();
        headers.set('Content-Type', contentType);
        if (contentLength) {
            headers.set('Content-Length', contentLength);
        }
        if (contentRange) {
            headers.set('Content-Range', contentRange);
            headers.set('Accept-Ranges', 'bytes');
        }
        // Public storage assets are cached for instant loads. Protected files are cached only in the
        // signed-in user's own browser, never by a shared cache, and only briefly.
        headers.set('Cache-Control', protectedBucket ? 'private, max-age=300' : 'public, max-age=31536000, immutable');
        headers.set('X-Content-Type-Options', 'nosniff');

        return new NextResponse(upstreamRes.body, {
            status: upstreamRes.status,
            headers,
        });
    } catch (err: any) {
        console.error('Storage proxy error:', err);
        return new NextResponse('Error fetching file', { status: 500 });
    }
}
