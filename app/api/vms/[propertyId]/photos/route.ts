import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { publicKioskGate, kioskDevice, getProperty, levelFor, atLeast } from '@/backend/lib/vms/context';
import { resolveCaller, isCallerError } from '@/backend/lib/auth/callerAccess';

/** Without staff login or a paired kiosk, a photo may only be added to a visit made in the last few minutes that has none yet. */
const FRESH_VISIT_MS = 15 * 60_000;

const BUCKET_NAME = 'visitor-photos';

// Create admin client for bypassing RLS
const getAdminClient = () => createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { autoRefreshToken: false, persistSession: false } }
);

/**
 * POST /api/vms/[propertyId]/photos
 * Upload visitor photo to Supabase Storage
 */
export async function POST(
    request: NextRequest,
    { params }: { params: Promise<{ propertyId: string }> }
) {
    try {
        const { propertyId } = await params;
        const gate = await publicKioskGate(request, propertyId, 'photo', 20);
        if (gate) return gate;
        const supabaseAdmin = getAdminClient();

        const formData = await request.formData();
        const file = formData.get('file') as File;
        const visitorId = formData.get('visitor_id') as string;

        if (!file) {
            return NextResponse.json({ error: 'No file provided' }, { status: 400 });
        }

        if (!visitorId) {
            return NextResponse.json({ error: 'visitor_id required' }, { status: 400 });
        }

        if (!['image/webp', 'image/jpeg', 'image/png'].includes(file.type)) {
            return NextResponse.json({ error: 'Only image files are allowed' }, { status: 400 });
        }

        // Staff and paired kiosks may (re)place any photo at this property. Anyone else
        // only the first photo of a visit that was just created, so existing visitors'
        // photos cannot be overwritten by guessing their visitor ID.
        let trusted = !!(await kioskDevice(request, propertyId));
        if (!trusted) {
            const caller = await resolveCaller(request);
            const property = await getProperty(propertyId);
            trusted = !isCallerError(caller) && !!property && atLeast(levelFor(caller, property), 'reception');
        }
        if (!trusted) {
            const { data: visit } = await supabaseAdmin
                .from('visitor_logs')
                .select('id, photo_url, checkin_time')
                .eq('visitor_id', visitorId)
                .eq('property_id', propertyId)
                .maybeSingle();
            const fresh = visit?.checkin_time && Date.now() - new Date(visit.checkin_time).getTime() < FRESH_VISIT_MS;
            if (!visit || visit.photo_url || !fresh) {
                return NextResponse.json({ error: 'This photo can no longer be changed here. Ask reception.' }, { status: 403 });
            }
        }

        // Validate file size (max 100KB after compression)
        if (file.size > 100 * 1024) {
            return NextResponse.json({ error: 'File too large. Max 100KB' }, { status: 400 });
        }

        // Generate path: {propertyId}/{visitorId}.webp
        const fileExt = file.type === 'image/webp' ? 'webp' : 'jpg';
        const filePath = `${propertyId}/${visitorId}.${fileExt}`;

        // Upload to Supabase Storage
        const { data: uploadData, error: uploadError } = await supabaseAdmin.storage
            .from(BUCKET_NAME)
            .upload(filePath, file, {
                cacheControl: '3600',
                upsert: true,
                contentType: file.type,
            });

        if (uploadError) {
            console.error('Upload error:', uploadError);
            return NextResponse.json({ error: 'Failed to upload photo' }, { status: 500 });
        }

        // Get public URL
        const { data: { publicUrl } } = supabaseAdmin.storage
            .from(BUCKET_NAME)
            .getPublicUrl(filePath);

        // Update visitor_logs with photo URL
        const { error: updateError } = await supabaseAdmin
            .from('visitor_logs')
            .update({ photo_url: publicUrl })
            .eq('visitor_id', visitorId)
            .eq('property_id', propertyId);

        if (updateError) {
            console.error('Update error:', updateError);
            // Photo uploaded but DB not updated - still return success with URL
        }

        return NextResponse.json({
            success: true,
            url: publicUrl,
            path: filePath,
        });
    } catch (error) {
        console.error('Photo upload error:', error);
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}
