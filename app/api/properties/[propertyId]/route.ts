import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/backend/lib/supabase/admin';
import { guardProperty } from '@/backend/lib/auth/callerAccess';
import { ensureCity } from '@/backend/lib/cities';

/**
 * GET /api/properties/[propertyId]
 * 
 * Fetch detail for a specific property
 */
export async function GET(
    request: NextRequest,
    { params }: { params: Promise<{ propertyId: string }> }
) {
    const { propertyId } = await params;
    const denied = await guardProperty(request, propertyId, { allowExternal: true });
    if (denied) return denied;

    try {
        const { data: property, error } = await supabaseAdmin
            .from('properties')
            .select('*')
            .eq('id', propertyId)
            .single();

        if (error) {
            console.error('[PropertyAPI] Error fetching property:', error.message);
            return NextResponse.json({ error: error.message }, { status: 404 });
        }

        return NextResponse.json(property);
    } catch (error: any) {
        console.error('[PropertyAPI] Internal error:', error.message);
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}

/**
 * PATCH /api/properties/[propertyId]
 * Update property details using service role
 */
export async function PATCH(
    request: NextRequest,
    { params }: { params: Promise<{ propertyId: string }> }
) {
    const { propertyId } = await params;
    const denied = await guardProperty(request, propertyId);
    if (denied) return denied;

    try {
        const body = await request.json();
        const updates: Record<string, any> = { ...body };
        if ('city' in body) {
            const resolvedCity = await ensureCity(body.city);
            updates.city = resolvedCity?.name ?? (body.city?.trim() || null);
            if (resolvedCity) {
                updates.city_id = resolvedCity.id;
            } else if (!updates.city && 'city_id' in body) {
                updates.city_id = null;
            }
        }
        const { data: property, error } = await supabaseAdmin
            .from('properties')
            .update(updates)
            .eq('id', propertyId)
            .select()
            .single();

        if (error) {
            console.error('[PropertyAPI] Error updating property:', error.message);
            return NextResponse.json({ error: error.message }, { status: 500 });
        }

        return NextResponse.json({ success: true, property });
    } catch (error: any) {
        console.error('[PropertyAPI] Internal update error:', error.message);
        return NextResponse.json({ error: error.message || 'Internal server error' }, { status: 500 });
    }
}
