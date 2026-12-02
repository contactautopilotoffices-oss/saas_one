import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/frontend/utils/supabase/server';
import { createAdminClient } from '@/frontend/utils/supabase/admin';
import { requisitionNotes } from '@/backend/lib/procurement/requisition-approval.mjs';

export async function POST(request: NextRequest) {
    try {
        const client = await createClient();
        const { data: { user }, error: authError } = await client.auth.getUser();
        if (authError || !user) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        const body = await request.json();
        const { requisition_ids, action } = body;
        const remarks = typeof body.remarks === 'string' ? body.remarks.trim() : '';

        if (!Array.isArray(requisition_ids) || requisition_ids.length === 0 || !['approve', 'reject'].includes(action)) {
            return NextResponse.json({ error: 'Select requisitions and choose approve or reject.' }, { status: 400 });
        }
        if (action === 'reject' && !remarks) {
            return NextResponse.json({ error: 'Please enter a comment/reason for rejection.' }, { status: 400 });
        }

        const admin = createAdminClient();
        const { data: profile, error: profileError } = await admin
            .from('users')
            .select('is_master_admin, full_name, email, deleted_at')
            .eq('id', user.id)
            .maybeSingle();

        if (profileError) throw profileError;
        if (!profile || profile.deleted_at) {
            return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
        }

        const { data: records, error: fetchErr } = await admin
            .from('property_monthly_requisitions')
            .select('*')
            .in('id', requisition_ids);

        if (fetchErr) throw fetchErr;
        if (!records || records.length === 0) {
            return NextResponse.json({ error: 'No matching requisitions found.' }, { status: 404 });
        }

        const orgIds = Array.from(new Set(records.map(r => r.organization_id).filter(Boolean)));
        const { data: memberships, error: memErr } = await admin
            .from('organization_memberships')
            .select('organization_id, role')
            .eq('user_id', user.id)
            .eq('is_active', true)
            .in('organization_id', orgIds);

        if (memErr) throw memErr;
        const roleByOrg = new Map<string, string>();
        for (const m of memberships || []) {
            roleByOrg.set(m.organization_id, (m.role || '').toLowerCase());
        }

        const approverName = profile.full_name || user.user_metadata?.full_name || user.email || 'Approver';
        const isApproval = action === 'approve';
        const newStatus = isApproval ? 'approved' : 'rejected';
        const now = new Date().toISOString();

        const updatedIds: string[] = [];
        const skippedIds: string[] = [];

        for (const existing of records) {
            if (existing.status !== 'pending_approval') {
                skippedIds.push(existing.id);
                continue;
            }
            const notesObj = requisitionNotes(existing);
            const targetApproverId = notesObj.approver_info?.id || notesObj.approver_info?.approver_id;
            const role = roleByOrg.get(existing.organization_id) || '';
            const isSuperAdmin = Boolean(profile.is_master_admin) || ['org_super_admin', 'ops_super_admin', 'master_admin'].includes(role);
            const isDesignated = Boolean(role && targetApproverId && targetApproverId === user.id);

            if (!isSuperAdmin && !isDesignated) {
                skippedIds.push(existing.id);
                continue;
            }

            const updatedApproverInfo = {
                ...(notesObj.approver_info || {}),
                id: user.id,
                name: approverName,
                email: profile.email || user.email,
                status: newStatus,
                remarks,
                actioned_at: now,
            };

            const statusHistory = [
                ...(Array.isArray(notesObj.status_history) ? notesObj.status_history : []),
                {
                    status: newStatus,
                    by_id: user.id,
                    by_name: approverName,
                    remarks: remarks || (isApproval ? 'Approved via cumulative batch review' : 'Rejected via cumulative batch review'),
                    timestamp: now,
                },
            ];

            const mergedNotes = JSON.stringify({
                ...notesObj,
                approver_info: updatedApproverInfo,
                status_history: statusHistory,
                updated_at: now,
            });

            const { data: updated, error: updErr } = await admin
                .from('property_monthly_requisitions')
                .update({
                    status: newStatus,
                    notes: mergedNotes,
                    updated_at: now,
                })
                .eq('id', existing.id)
                .eq('status', 'pending_approval')
                .select('id')
                .maybeSingle();

            if (updErr || !updated) {
                skippedIds.push(existing.id);
            } else {
                updatedIds.push(updated.id);
            }
        }

        if (updatedIds.length === 0) {
            return NextResponse.json(
                { error: 'No pending requisitions were authorized or eligible for update.' },
                { status: 403 }
            );
        }

        return NextResponse.json({
            success: true,
            action,
            updated_count: updatedIds.length,
            updated_ids: updatedIds,
            skipped_ids: skippedIds,
        });
    } catch (err: any) {
        console.error('[Bulk Approve Action Error]:', err);
        return NextResponse.json({ error: err.message || 'Internal server error' }, { status: 500 });
    }
}
