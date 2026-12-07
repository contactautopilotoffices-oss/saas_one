import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/backend/lib/supabase/admin';
import { resolveCaller, isCallerError, forbidden, isOrgAdmin, allPropertyIds, propertyOrgId } from '@/backend/lib/auth/callerAccess';
import { ensureCity } from '@/backend/lib/cities';

/**
 * POST /api/properties
 * 
 * Create a new property for an organization
 * Uses service role - bypasses RLS
 */
export async function POST(request: NextRequest) {
    try {
        const caller = await resolveCaller(request);
        if (isCallerError(caller)) return caller;
        const body = await request.json();
        const {
            organization_id,
            name,
            address,
            city,
            capacity,
            image_url,
            is_active = true
        } = body;

        // Validate required fields
        if (!organization_id || !name) {
            return NextResponse.json({
                error: 'Missing required fields: organization_id, name'
            }, { status: 400 });
        }

        // Only an admin of that organisation (or a master admin) may add a property to it.
        if (!isOrgAdmin(caller, organization_id)) {
            return forbidden('Forbidden: only an organisation admin can add properties');
        }

        // Validate capacity
        if (capacity && (typeof capacity !== 'number' || capacity <= 0)) {
            return NextResponse.json({
                error: 'Capacity must be a positive integer'
            }, { status: 400 });
        }

        // Generate property code
        const { data: codeData, error: codeError } = await supabaseAdmin
            .rpc('generate_property_code', { p_org_id: organization_id });

        if (codeError) {
            console.error('Error generating property code:', codeError);
            return NextResponse.json({
                error: 'Failed to generate property code',
                details: codeError.message
            }, { status: 500 });
        }

        const property_code = codeData;

        // Auto-set status based on is_active
        const status = is_active ? 'active' : 'inactive';

        const resolvedCity = await ensureCity(city);

        // Create property
        const { data: property, error: insertError } = await supabaseAdmin
            .from('properties')
            .insert({
                organization_id,
                name,
                code: property_code,
                address: address || null,
                city: resolvedCity?.name ?? (city || null),
                ...(resolvedCity ? { city_id: resolvedCity.id } : {}),
                capacity: capacity || null,
                image_url: image_url || null,
                is_active,
                status
            })
            .select()
            .single();

        if (insertError) {
            console.error('Error creating property:', insertError);
            return NextResponse.json({
                error: 'Failed to create property',
                details: insertError.message
            }, { status: 500 });
        }

        return NextResponse.json({
            success: true,
            property
        }, { status: 201 });

    } catch (error: any) {
        console.error('Property creation API error:', error);
        return NextResponse.json({
            error: 'Internal server error',
            details: error.message
        }, { status: 500 });
    }
}
export async function GET(request: NextRequest) {
    try {
        const { searchParams } = new URL(request.url);
        const organizationId = searchParams.get('organizationId') || searchParams.get('organization_id');

        if (!organizationId) {
            return NextResponse.json({ error: 'Organization ID is required' }, { status: 400 });
        }

        // Simple UUID validation
        const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
        if (!uuidRegex.test(organizationId)) {
            return NextResponse.json([]);
        }

        // Signed-in callers only. An organisation member (or master admin) sees every property of
        // the organisation; someone who only belongs to some properties sees just those.
        const caller = await resolveCaller(request);
        if (isCallerError(caller)) return caller;
        const isOrgMember = caller.isMasterAdmin || caller.orgMemberships.some(m => m.organization_id === organizationId);
        const ownPropertyIds = allPropertyIds(caller);
        if (!isOrgMember && ownPropertyIds.length === 0) {
            return forbidden('Forbidden: no access to this organization');
        }
        const onlyIds = isOrgMember ? null : ownPropertyIds;

        let { data: properties, error } = await (onlyIds
            ? supabaseAdmin.from('properties').select('*').eq('organization_id', organizationId).in('id', onlyIds).is('deleted_at', null).order('name')
            : supabaseAdmin.from('properties').select('*').eq('organization_id', organizationId).is('deleted_at', null).order('name'));

        if (error) {
            // Defensive fallback if deleted_at column does not exist in DB schema yet (Postgres code 42703)
            if (error.code === '42703' || error.message?.includes('deleted_at')) {
                console.warn('[PropertyAPI] properties.deleted_at column missing, falling back to basic query.');
                const fallback = await (onlyIds
                    ? supabaseAdmin.from('properties').select('*').eq('organization_id', organizationId).in('id', onlyIds).order('name')
                    : supabaseAdmin.from('properties').select('*').eq('organization_id', organizationId).order('name'));
                properties = fallback.data;
                error = fallback.error;
            }
        }

        if (error) {
            console.error('Error fetching properties:', error);
            return NextResponse.json({ error: error.message }, { status: 500 });
        }

        return NextResponse.json(properties || []);
    } catch (error: any) {
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}

/**
 * DELETE /api/properties?id=<propertyId>
 * Soft delete property (sets is_active = false and deleted_at = NOW())
 */
export async function DELETE(request: NextRequest) {
    try {
        const { searchParams } = new URL(request.url);
        const propertyId = searchParams.get('id');

        if (!propertyId) {
            return NextResponse.json({ error: 'Property ID is required' }, { status: 400 });
        }

        // Only an admin of the property's organisation (or a master admin) may remove it.
        const caller = await resolveCaller(request);
        if (isCallerError(caller)) return caller;
        const orgId = await propertyOrgId(propertyId);
        if (!orgId) return NextResponse.json({ error: 'Property not found' }, { status: 404 });
        if (!isOrgAdmin(caller, orgId)) {
            return forbidden('Forbidden: only an organisation admin can remove properties');
        }

        const now = new Date().toISOString();
        let { error } = await supabaseAdmin
            .from('properties')
            .update({
                is_active: false,
                status: 'inactive',
                deleted_at: now
            })
            .eq('id', propertyId);

        if (error && (error.code === '42703' || error.message?.includes('deleted_at'))) {
            // Fallback if deleted_at column does not exist yet
            const fallback = await supabaseAdmin
                .from('properties')
                .update({
                    is_active: false,
                    status: 'inactive'
                })
                .eq('id', propertyId);
            error = fallback.error;
        }

        if (error) {
            console.error('Error soft deleting property:', error);
            return NextResponse.json({ error: error.message }, { status: 500 });
        }

        return NextResponse.json({ success: true, message: 'Property soft-deleted' });
    } catch (error: any) {
        console.error('Property delete API error:', error);
        return NextResponse.json({ error: 'Internal server error', details: error.message }, { status: 500 });
    }
}
