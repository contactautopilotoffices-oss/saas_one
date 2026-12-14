import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/frontend/utils/supabase/server';
import { createAdminClient } from '@/frontend/utils/supabase/admin';
import { canAssignProperties } from '@/backend/lib/users/managementRoles';

/**
 * GET /api/users/assign-property?userId=...&organizationId=...
 * List a user's active property assignments in one organization.
 * Read on the server because property_memberships RLS only lets a user read
 * their own rows (or a master admin read all), so an org super admin reading
 * another user's rows from the browser got nothing back and the added
 * properties vanished on refresh. Same caller check as POST.
 */
export async function GET(request: NextRequest) {
    try {
        const supabase = await createClient();
        const { data: { user }, error: authError } = await supabase.auth.getUser();
        if (authError || !user) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        const userId = request.nextUrl.searchParams.get('userId');
        const organizationId = request.nextUrl.searchParams.get('organizationId');
        if (!userId || !organizationId) {
            return NextResponse.json({ error: 'Missing required fields: userId, organizationId' }, { status: 400 });
        }

        const adminClient = createAdminClient();
        const [{ data: callerMembership }, { data: callerProfile }] = await Promise.all([
            adminClient.from('organization_memberships').select('role')
                .eq('user_id', user.id).eq('organization_id', organizationId).eq('is_active', true).maybeSingle(),
            adminClient.from('users').select('is_master_admin').eq('id', user.id).maybeSingle(),
        ]);
        if (callerProfile?.is_master_admin !== true && !canAssignProperties(callerMembership?.role)) {
            return NextResponse.json({ error: 'Only organization super admins or master admins can view property assignments' }, { status: 403 });
        }

        const { data, error } = await adminClient
            .from('property_memberships')
            .select('property_id, role, properties!inner(name, organization_id)')
            .eq('user_id', userId)
            .eq('is_active', true)
            .eq('properties.organization_id', organizationId);
        if (error) throw error;

        type Row = { property_id: string; role: string; properties: { name: string | null } | { name: string | null }[] | null };
        const properties = ((data || []) as Row[]).map(r => {
            const prop = Array.isArray(r.properties) ? r.properties[0] : r.properties;
            return { property_id: r.property_id, name: prop?.name || r.property_id, role: r.role };
        });
        return NextResponse.json({ properties });
    } catch (error) {
        console.error('List property assignments error:', error);
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}

/**
 * POST /api/users/assign-property
 * Add or remove a property assignment for an existing user.
 * Used by org super admin to give a user access to multiple properties.
 *
 * Body:
 *   userId        - target user's ID
 *   propertyId    - property to assign/unassign
 *   role          - role to assign (e.g. 'property_admin', 'staff', 'mst')
 *   organizationId - org scope for auth check
 *   action        - 'add' | 'remove'  (default: 'add')
 */
export async function POST(request: NextRequest) {
    try {
        const supabase = await createClient();
        const { data: { user }, error: authError } = await supabase.auth.getUser();

        if (authError || !user) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        const body = await request.json();
        const { userId, propertyId, role, organizationId, action = 'add' } = body;

        if (!userId || !propertyId || !organizationId) {
            return NextResponse.json(
                { error: 'Missing required fields: userId, propertyId, organizationId' },
                { status: 400 }
            );
        }

        const adminClient = createAdminClient();

        if (!['add', 'remove'].includes(action)) {
            return NextResponse.json({ error: 'Action must be add or remove' }, { status: 400 });
        }
        const { data: property, error: propertyError } = await adminClient.from('properties')
            .select('organization_id').eq('id', propertyId).maybeSingle();
        if (propertyError) throw propertyError;
        if (!property || property.organization_id !== organizationId) {
            return NextResponse.json({ error: 'Property does not belong to the supplied organization' }, { status: 400 });
        }

        // Verify caller is org_super_admin or master_admin for this org
        const { data: callerMembership } = await adminClient
            .from('organization_memberships')
            .select('role')
            .eq('user_id', user.id)
            .eq('organization_id', organizationId)
            .eq('is_active', true)
            .maybeSingle();

        const { data: callerProfile } = await adminClient
            .from('users')
            .select('is_master_admin')
            .eq('id', user.id)
            .maybeSingle();

        const isAuthorized =
            callerProfile?.is_master_admin === true ||
            canAssignProperties(callerMembership?.role);

        if (!isAuthorized || (role === 'master_admin' && !callerProfile?.is_master_admin)) {
            return NextResponse.json({ error: 'Only organization super admins or master admins can assign properties' }, { status: 403 });
        }

        if (action === 'remove') {
            // Deactivate the membership (don't delete, preserves history)
            const { error } = await adminClient
                .from('property_memberships')
                .update({ is_active: false, approval_status: 'inactive', updated_by: user.id, updated_at: new Date().toISOString() })
                .eq('user_id', userId)
                .eq('property_id', propertyId);

            if (error) {
                console.error('Remove property membership error:', error);
                return NextResponse.json({ error: 'Failed to remove property access' }, { status: 500 });
            }

            await adminClient.from('user_management_audit_logs').insert({
                action: 'assign_property_remove',
                target_user_id: userId,
                admin_user_id: user.id,
                details: { propertyId, organizationId }
            });

            return NextResponse.json({ success: true, action: 'removed' });
        }

        // action === 'add': upsert the membership
        const { data: existing } = await adminClient
            .from('property_memberships')
            .select('user_id, is_active, role')
            .eq('user_id', userId)
            .eq('property_id', propertyId)
            .maybeSingle();

        if (existing) {
            // Reactivate and update role
            const { error } = await adminClient
                .from('property_memberships')
                .update({ is_active: true, approval_status: 'approved', role: role || existing.role, updated_by: user.id, updated_at: new Date().toISOString() })
                .eq('user_id', userId)
                .eq('property_id', propertyId);

            if (error) {
                console.error('Update property membership error:', error);
                return NextResponse.json({ error: 'Failed to update property access' }, { status: 500 });
            }
        } else {
            // Insert new membership
            const { error } = await adminClient
                .from('property_memberships')
                .insert({
                    user_id: userId,
                    property_id: propertyId,
                    organization_id: organizationId,
                    role: role || 'property_admin',
                    is_active: true,
                    approval_status: 'approved',
                });

            if (error) {
                console.error('Insert property membership error:', error);
                return NextResponse.json({ error: 'Failed to assign property access' }, { status: 500 });
            }
        }

        await adminClient.from('user_management_audit_logs').insert({
            action: 'assign_property_add',
            target_user_id: userId,
            admin_user_id: user.id,
            details: { propertyId, organizationId, role: role || (existing ? existing.role : 'property_admin') }
        });

        return NextResponse.json({ success: true, action: 'added' });
    } catch (error) {
        console.error('Assign property error:', error);
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}
