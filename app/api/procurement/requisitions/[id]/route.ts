import {
    siteVendorQuotation,
    siteEditInfo,
    siteEditHistory,
    canSiteEditRequisition,
    prepareRequisitionEdit,
} from '@/backend/lib/procurement/requisition-approval.mjs';
import { prepareRequisitionArtifacts } from '@/backend/lib/procurement/requisitionSubmission';
import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/frontend/utils/supabase/server';
import { createAdminClient } from '@/frontend/utils/supabase/admin';
import { WhatsAppEventProcessor } from '@/backend/services/WhatsAppEventProcessor';
import { EmailService } from '@/backend/services/EmailService';
import { EmailRecipientResolver } from '@/backend/services/EmailRecipientResolver';
import { signStorageUrl } from '@/backend/lib/storage/protectedBuckets';
import { resolveCaller, isCallerError, forbidden, guardOrg, propertyOrgId, canUseProperty, belongsToOrg } from '@/backend/lib/auth/callerAccess';

const MONTH_NAMES = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December'
];

export async function GET(
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const { id } = await params;
        if (!id) {
            return NextResponse.json({ error: 'Requisition ID is required' }, { status: 400 });
        }
        // Sign-in first, so a missing and a forbidden requisition look the same to an outsider.
        const caller = await resolveCaller(request);
        if (isCallerError(caller)) return caller;

        const adminSupabase = createAdminClient();

        const { data: req, error } = await adminSupabase
            .from('property_monthly_requisitions')
            .select('*')
            .eq('id', id)
            .maybeSingle();

        if (error || !req) {
            return NextResponse.json({ error: 'Requisition not found' }, { status: 404 });
        }
        {
            const orgId = req.organization_id || (req.property_id ? await propertyOrgId(req.property_id) : null);
            const allowed = req.property_id ? canUseProperty(caller, req.property_id, orgId) : !!orgId && (await guardOrg(request, orgId)) === null;
            if (!allowed) return forbidden('Forbidden: no access to this requisition');
        }

        let propertyObj: any = null;
        if (req.property_id) {
            const { data: prop } = await adminSupabase.from('properties').select('id, name, address, city').eq('id', req.property_id).maybeSingle();
            if (prop) propertyObj = prop;
        }

        let uploaderObj: any = null;
        if (req.uploaded_by) {
            const { data: u } = await adminSupabase.from('users').select('id, full_name, email, phone').eq('id', req.uploaded_by).maybeSingle();
            if (u) uploaderObj = u;
        }

        let parsedData: any = {};
        try {
            if (req.notes && typeof req.notes === 'string' && req.notes.trim().startsWith('{')) {
                parsedData = JSON.parse(req.notes);
            } else if (typeof req.notes === 'object' && req.notes !== null) {
                parsedData = req.notes;
            }
        } catch {
            parsedData = {};
        }

        return NextResponse.json({
            requisition: {
                ...req,
                property: propertyObj,
                uploader: uploaderObj,
                items: parsedData.items || [],
                categories: parsedData.categories || [],
                total_estimated_amount: parsedData.total_estimated_amount || req.total_estimated_amount || 0,
                total_items_count: parsedData.items?.length || 0,
                site_notes: parsedData.site_notes || parsedData.creator_notes || (typeof req.notes === 'string' && !req.notes.trim().startsWith('{') ? req.notes : '') || '',
                vendor_quotation: siteVendorQuotation({ ...req, vendor_quotation: parsedData.vendor_quotation }),
                approver_info: parsedData.approver_info || null,
                po_info: parsedData.po_info || null,
                edit_info: siteEditInfo({ notes: parsedData }),
                edit_history: siteEditHistory({ notes: parsedData }),
            }
        });
    } catch (err: any) {
        console.error('[Requisition Single GET Error]:', err);
        return NextResponse.json({ error: 'Internal server error', details: err.message }, { status: 500 });
    }
}

export async function PATCH(
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const { id } = await params;
        if (!id) {
            return NextResponse.json({ error: 'Requisition ID is required' }, { status: 400 });
        }

        const session = await createClient();
        const { data: { user }, error: authError } = await session.auth.getUser();
        if (authError || !user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        const adminSupabase = createAdminClient();
        const contentType = request.headers.get('content-type') || '';

        // Fetch existing record without strict joins
        const { data: existing, error: fetchErr } = await adminSupabase
            .from('property_monthly_requisitions')
            .select('*')
            .eq('id', id)
            .maybeSingle();

        if (fetchErr || !existing) {
            return NextResponse.json({ error: 'Requisition not found' }, { status: 404 });
        }

        const { data: profile, error: profileError } = await adminSupabase.from('users')
            .select('id, full_name, email, is_master_admin, deleted_at').eq('id', user.id).maybeSingle();
        if (profileError) throw profileError;
        if (!profile || profile.deleted_at) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
        const isMultipart = contentType.includes('multipart/form-data');
        const isJson = contentType.includes('application/json');
        if (!isMultipart && !isJson) {
            return NextResponse.json({ error: 'Unsupported content type.' }, { status: 400 });
        }

        const formData = isMultipart ? await request.formData() : null;
        const jsonBody = isJson ? await request.json() : null;
        const requestAction = isMultipart
            ? ((formData!.get('action') as string) || 'submit_for_approval')
            : (jsonBody?.action || '');

        if (requestAction === 'move_month') {
            if (!profile.is_master_admin) {
                const { data: memberships, error } = await adminSupabase.from('organization_memberships')
                    .select('role').eq('organization_id', existing.organization_id).eq('user_id', user.id).eq('is_active', true);
                if (error) throw error;
                const roles = ['procurement', 'purchase_manager', 'purchase_executive', 'org_super_admin', 'ops_super_admin', 'master_admin'];
                if (!memberships?.some(member => roles.includes(member.role))) {
                    return NextResponse.json({ error: 'Procurement or administrator access is required.' }, { status: 403 });
                }
            }
            const newMonth = Number(jsonBody?.requisition_month);
            const newYear = Number(jsonBody?.requisition_year);
            if (!Number.isInteger(newMonth) || newMonth < 1 || newMonth > 12 || !Number.isInteger(newYear) || newYear < 2020 || newYear > 2100) {
                return NextResponse.json({ error: 'Valid requisition_month (1-12) and requisition_year are required.' }, { status: 400 });
            }
            const { data: moved, error: moveErr } = await adminSupabase
                .from('property_monthly_requisitions')
                .update({
                    requisition_month: newMonth,
                    requisition_year: newYear,
                    updated_at: new Date().toISOString(),
                })
                .eq('id', id)
                .select('*')
                .single();
            if (moveErr) throw moveErr;
            return NextResponse.json({ success: true, requisition: moved });
        }

        let propertyObj: any = null;
        if (existing.property_id) {
            const { data: prop } = await adminSupabase.from('properties').select('id, name, address, city').eq('id', existing.property_id).maybeSingle();
            if (prop) propertyObj = prop;
        }

        let uploaderObj: any = null;
        if (existing.uploaded_by) {
            const { data: u } = await adminSupabase.from('users').select('id, full_name, email, phone').eq('id', existing.uploaded_by).maybeSingle();
            if (u) uploaderObj = u;
        }

        let existingNotesObj: any = {};
        try {
            if (existing.notes && typeof existing.notes === 'string' && existing.notes.trim().startsWith('{')) {
                existingNotesObj = JSON.parse(existing.notes);
            } else if (typeof existing.notes === 'object' && existing.notes !== null) {
                existingNotesObj = existing.notes;
            }
        } catch {
            existingNotesObj = { site_notes: typeof existing.notes === 'string' ? existing.notes : '' };
        }

        // Site team / admin requisition edit & re-upload path (JSON sheet or replacement .xlsx FormData)
        if (requestAction === 'edit_requisition') {
            const caller = await resolveCaller(request);
            if (isCallerError(caller)) return caller;
            const canEditProp = existing.property_id
                ? canUseProperty(caller, existing.property_id, existing.organization_id)
                : false;
            const isCreatorInOrg = existing.uploaded_by === user.id && await belongsToOrg(caller, existing.organization_id);
            if (!canEditProp && !isCreatorInOrg) {
                return forbidden('You do not have permission to edit this requisition.');
            }

            if (!canSiteEditRequisition(existing)) {
                return NextResponse.json({
                    error: `Requisition in status '${existing.status}' can no longer be edited. Use Replace Comparison File if already sent for approval.`,
                }, { status: 409 });
            }

            const uploadedFile = isMultipart ? (formData!.get('file') as File | null) : null;
            const rawFloor = isMultipart ? formData!.get('floor_tag') : jsonBody?.floor_tag;
            const floorTag = (typeof rawFloor === 'string' && rawFloor.trim()) ? rawFloor.trim() : (existing.floor_tag || 'All Floors');
            const rawSiteNotes = isMultipart
                ? ((formData!.get('site_notes') as string) ?? (formData!.get('notes') as string) ?? '')
                : (jsonBody?.site_notes ?? jsonBody?.notes ?? '');
            const siteNotes = typeof rawSiteNotes === 'string' ? rawSiteNotes : '';

            let rawItems = Array.isArray(existingNotesObj.items) ? existingNotesObj.items : [];
            if (isJson) {
                if (!Array.isArray(jsonBody?.items)) {
                    return NextResponse.json({ error: 'Items list is required when editing a requisition.' }, { status: 400 });
                }
                rawItems = jsonBody.items;
            } else if (formData?.get('items')) {
                try {
                    const parsedFormItems = JSON.parse(String(formData.get('items')));
                    if (Array.isArray(parsedFormItems)) rawItems = parsedFormItems;
                } catch {
                    // keep existing items list when multipart only attaches an updated spreadsheet
                }
            }

            const editSummary = isMultipart
                ? ((formData!.get('edit_summary') as string) || '')
                : (typeof jsonBody?.edit_summary === 'string' ? jsonBody.edit_summary : '');

            const artifacts = await prepareRequisitionArtifacts(adminSupabase, {
                organizationId: existing.organization_id,
                propertyId: existing.property_id,
                requisitionMonth: existing.requisition_month,
                requisitionYear: existing.requisition_year,
                floorTag,
                siteNotes,
                userId: existing.uploaded_by || user.id,
                items: rawItems,
                file: uploadedFile,
            });

            const nowIso = new Date().toISOString();
            const editorName = profile.full_name || profile.email || caller.email || user.email || 'Site Team';
            const updatedNotesObj = prepareRequisitionEdit(existing, {
                baseNotes: artifacts.baseNotesObj,
                editorId: user.id,
                editorName,
                editedAt: nowIso,
                nextStatus: 'submitted',
                summary: editSummary,
            });

            let editQuery = adminSupabase
                .from('property_monthly_requisitions')
                .update({
                    floor_tag: floorTag,
                    file_url: artifacts.publicUrl,
                    file_name: artifacts.uploadedFileName,
                    file_size_bytes: artifacts.fileSizeBytes,
                    notes: JSON.stringify(updatedNotesObj),
                    status: 'submitted',
                    updated_at: nowIso,
                    is_over_budget: artifacts.isOverBudget,
                    budget_limit: artifacts.allocatedBudgetLimit,
                    over_budget_amount: artifacts.overBudgetAmount,
                })
                .eq('id', id)
                .eq('organization_id', existing.organization_id)
                .eq('status', existing.status);

            editQuery = existing.updated_at
                ? editQuery.eq('updated_at', existing.updated_at)
                : editQuery.is('updated_at', null);

            const { data: updatedEditRecord, error: editUpdateError } = await editQuery
                .select('*')
                .maybeSingle();

            if (editUpdateError || !updatedEditRecord) {
                return NextResponse.json({
                    error: 'Requisition changed or could not be updated. Refresh and retry.',
                }, { status: 409 });
            }

            const editInfo = siteEditInfo({ notes: updatedNotesObj });
            const editHistory = siteEditHistory({ notes: updatedNotesObj });

            try {
                await adminSupabase.from('event_outbox').insert({
                    event_type: 'REQUISITION_EDITED',
                    entity_id: id,
                    payload: {
                        requisition_id: id,
                        property_id: existing.property_id,
                        organization_id: existing.organization_id,
                        floor_tag: floorTag,
                        requisition_month: existing.requisition_month,
                        requisition_year: existing.requisition_year,
                        file_name: artifacts.uploadedFileName,
                        file_url: artifacts.publicUrl,
                        total_amount: artifacts.totalEstimatedAmount,
                        total_estimated_amount: artifacts.totalEstimatedAmount,
                        edited_by_id: user.id,
                        edited_by_name: editorName,
                        edited_at: nowIso,
                        edit_info: editInfo,
                        status: 'submitted',
                    },
                });
            } catch (outboxErr) {
                console.warn('[Requisition Edit Outbox Warning]:', outboxErr);
            }

            return NextResponse.json({
                success: true,
                requisition: {
                    ...updatedEditRecord,
                    property: propertyObj,
                    uploader: uploaderObj,
                    items: updatedNotesObj.items || [],
                    categories: updatedNotesObj.categories || [],
                    total_estimated_amount: updatedNotesObj.total_estimated_amount || 0,
                    total_items_count: updatedNotesObj.items?.length || 0,
                    site_notes: updatedNotesObj.site_notes || '',
                    vendor_quotation: siteVendorQuotation({ ...updatedEditRecord, vendor_quotation: updatedNotesObj.vendor_quotation }),
                    approver_info: updatedNotesObj.approver_info || null,
                    po_info: updatedNotesObj.po_info || null,
                    edit_info: editInfo,
                    edit_history: editHistory,
                    is_over_budget: Boolean(artifacts.isOverBudget),
                    budget_limit: artifacts.allocatedBudgetLimit || 0,
                    over_budget_amount: artifacts.overBudgetAmount || 0,
                    budget_breakdown: updatedNotesObj.budget_breakdown || null,
                },
            });
        }

        if (!profile.is_master_admin) {
            const { data: memberships, error } = await adminSupabase.from('organization_memberships')
                .select('role').eq('organization_id', existing.organization_id).eq('user_id', user.id).eq('is_active', true);
            if (error) throw error;
            const roles = ['procurement', 'purchase_manager', 'purchase_executive', 'org_super_admin', 'ops_super_admin', 'master_admin'];
            if (!memberships?.some(member => roles.includes(member.role))) {
                return NextResponse.json({ error: 'Procurement or administrator access is required.' }, { status: 403 });
            }
        }
        if (!isMultipart || !formData) {
            return NextResponse.json({ error: 'Use the individual approval endpoint for decisions, or the quotation/PO form.' }, { status: 400 });
        }

        let updateStatus = existing.status;
        let vendorQuotationData = siteVendorQuotation(existing);
        let approverInfoData = existingNotesObj.approver_info || null;
        let poInfoData = existingNotesObj.po_info || null;

        if (isMultipart && formData) {
            const action = requestAction;

            if (!['issue_po', 'submit_for_approval'].includes(action)) {
                return NextResponse.json({ error: 'Invalid requisition action.' }, { status: 400 });
            }
            if (action === 'issue_po' && existing.status !== 'approved') {
                return NextResponse.json({ error: 'Review and approve this requisition before issuing a PO.' }, { status: 409 });
            }
            // A quote already sent is replaced through the re-approval route, which flags the change for the approver.
            if (action === 'submit_for_approval' && !['submitted', 'uploaded', 'acknowledged'].includes(existing.status)) {
                return NextResponse.json({ error: 'This requisition was already sent for approval. Use Replace Comparison File to upload a corrected file.' }, { status: 409 });
            }
            if (action === 'issue_po') {
                const poNumber = formData.get('po_number') as string || '';
                const vendorName = formData.get('vendor_name') as string || vendorQuotationData?.vendor_name || '';
                const totalPoAmount = parseFloat(formData.get('total_po_amount') as string || String(vendorQuotationData?.total_quoted_amount ?? existingNotesObj.total_estimated_amount ?? existing.total_estimated_amount ?? 0));
                const expectedDeliveryDate = formData.get('expected_delivery_date') as string || '';
                const poNotes = formData.get('po_notes') as string || '';
                const poFile = formData.get('po_file') as File | null;

                let poFileUrl = poInfoData?.file_url || '';
                let poFileName = poInfoData?.file_name || '';

                if (poFile) {
                    const poPath = `${existing.organization_id}/${existing.property_id}/po_${Date.now()}_${poFile.name}`;
                    const arrayBuffer = await poFile.arrayBuffer();
                    const buffer = Buffer.from(arrayBuffer);

                    const { data: uploadData, error: poUploadErr } = await adminSupabase.storage
                        .from('procurement_requisitions')
                        .upload(poPath, buffer, { upsert: true, contentType: poFile.type || 'application/octet-stream' });

                    if (!poUploadErr && uploadData) {
                        poFileUrl = `/api/storage/procurement_requisitions/${uploadData.path}`;
                        poFileName = poFile.name;
                    }
                }

                poInfoData = {
                    po_number: poNumber,
                    vendor_name: vendorName,
                    total_po_amount: totalPoAmount,
                    expected_delivery_date: expectedDeliveryDate,
                    notes: poNotes,
                    file_url: poFileUrl,
                    file_name: poFileName,
                    issued_at: new Date().toISOString()
                };

                updateStatus = 'ordered';
            } else {
                const vendorName = (formData.get('vendor_name') as string || vendorQuotationData?.vendor_name || '').trim() || 'Vendor Quote';
                const totalQuotedAmount = parseFloat(formData.get('total_quoted_amount') as string || '0') || (Number(existing.total_estimated_amount) || Number(existingNotesObj.total_estimated_amount) || 0);
                const vendorNotes = formData.get('vendor_notes') as string || '';
                const targetApproverId = formData.get('target_approver_id') as string || '';
                const quoteFile = formData.get('quote_file') as File | null;
                const { data: targetMember, error: targetError } = await adminSupabase.from('organization_memberships')
                    .select('role').eq('organization_id', existing.organization_id).eq('user_id', targetApproverId).eq('is_active', true).maybeSingle();
                if (targetError) throw targetError;
                if (!targetMember || !['org_super_admin', 'ops_super_admin'].includes(targetMember.role)) {
                    return NextResponse.json({ error: 'Choose an active Org Super Admin or Ops Super Admin in this organization.' }, { status: 400 });
                }

                let fileUrl = vendorQuotationData?.file_url || '';
                let fileName = vendorQuotationData?.file_name || '';

                if (quoteFile) {
                    const quotePath = `${existing.organization_id}/${existing.property_id}/quotes_${Date.now()}_${quoteFile.name}`;
                    const arrayBuffer = await quoteFile.arrayBuffer();
                    const buffer = Buffer.from(arrayBuffer);

                    const { data: uploadData, error: quoteUploadErr } = await adminSupabase.storage
                        .from('procurement_requisitions')
                        .upload(quotePath, buffer, { upsert: true, contentType: quoteFile.type || 'application/octet-stream' });

                    if (!quoteUploadErr && uploadData) {
                        fileUrl = `/api/storage/procurement_requisitions/${uploadData.path}`;
                        fileName = quoteFile.name;
                    }
                }

                vendorQuotationData = {
                    vendor_name: vendorName,
                    total_quoted_amount: totalQuotedAmount,
                    notes: vendorNotes,
                    file_url: fileUrl,
                    file_name: fileName,
                    uploaded_at: new Date().toISOString()
                };

                if (targetApproverId) {
                    const { data: approverUser } = await adminSupabase.from('users').select('id, full_name, email, phone').eq('id', targetApproverId).single();
                    approverInfoData = {
                        id: targetApproverId,
                        name: approverUser?.full_name || 'Approver',
                        email: approverUser?.email || '',
                        phone: approverUser?.phone || '',
                        assigned_at: new Date().toISOString(),
                        status: 'pending'
                    };
                }

                if (action === 'submit_for_approval') {
                    updateStatus = 'pending_approval';
                }
            }
        } else {
            const body = await request.json();
            return NextResponse.json({ error: 'Use the individual approval endpoint for decisions.' }, { status: 400 });
        }

        const mergedNotes = JSON.stringify({
            ...existingNotesObj,
            vendor_quotation: vendorQuotationData,
            approver_info: approverInfoData,
            po_info: poInfoData,
            updated_at: new Date().toISOString()
        });

        const { data: updatedRecord, error: updateError } = await adminSupabase
            .from('property_monthly_requisitions')
            .update({
                status: updateStatus,
                notes: mergedNotes,
                updated_at: new Date().toISOString()
            })
            .eq('id', id).eq('organization_id', existing.organization_id)
            .eq('status', existing.status).eq('updated_at', existing.updated_at)
            .select('*')
            .maybeSingle();

        if (updateError || !updatedRecord) {
            return NextResponse.json({ error: 'Requisition changed or could not be updated. Refresh and retry.' }, { status: 409 });
        }

        // If status moved to pending_approval, notify Approver via Email & WhatsApp
        if (updateStatus === 'pending_approval' && approverInfoData?.id) {
            const monthName = MONTH_NAMES[(existing.requisition_month || 1) - 1];
            const propertyName = propertyObj?.name || 'Site Property';
            const totalAmount = vendorQuotationData?.total_quoted_amount || existingNotesObj.total_estimated_amount || existing.total_estimated_amount || 0;

            (async () => {
                try {
                    const emailResolution = await EmailRecipientResolver.resolveRecipients({
                        organizationId: existing.organization_id,
                        propertyId: existing.property_id,
                        featureKey: 'requisition_approval_requested',
                        contextualEmails: approverInfoData.email ? [approverInfoData.email] : []
                    });

                    if (emailResolution.enabled && emailResolution.emails.length > 0) {
                        // E-mail links cannot use a browser session: sign the stored link.
                        const quoteLink = vendorQuotationData?.file_url ? await signStorageUrl(vendorQuotationData.file_url) : null;
                        await EmailService.sendGenericNotificationEmail({
                            emailTo: emailResolution.emails.join(', '),
                            subject: `[Action Required] Requisition Approval for ${propertyName} (${monthName} ${existing.requisition_year})`,
                            title: `Requisition Approval Requested`,
                            htmlBody: `
                                <p>Hello <b>${approverInfoData.name || 'Approver'}</b>,</p>
                                <p>Procurement has finalized vendor quotations for <b>${propertyName}</b> (${monthName} ${existing.requisition_year}) and requested your review & approval.</p>
                                <ul>
                                    <li><b>Site:</b> ${propertyName}</li>
                                    <li><b>Quoted Amount:</b> ₹${Number(totalAmount).toLocaleString('en-IN')}</li>
                                    <li><b>Vendor:</b> ${vendorQuotationData?.vendor_name || 'Selected Vendor'}</li>
                                    ${quoteLink ? `<li><b>Quotation Sheet:</b> <a href="${quoteLink}" target="_blank">Download Attached Quote</a></li>` : ''}
                                </ul>
                                <p>Please open the Autopilot App UI to review the items and approve/reject.</p>
                            `
                        });
                    }

                    await WhatsAppEventProcessor.dispatch({
                        featureKey: 'requisition_approval_requested',
                        templateEventKey: 'requisition_approval_requested',
                        organizationId: existing.organization_id,
                        propertyId: existing.property_id,
                        entityId: existing.id,
                        contextualUserIds: { approverId: approverInfoData.id },
                        paramValues: {
                            approver_name: approverInfoData.name || 'Director',
                            property: propertyName,
                            month: monthName,
                            year: String(existing.requisition_year || new Date().getFullYear()),
                            vendor_name: vendorQuotationData?.vendor_name || 'Selected Vendor',
                            total_amount: Number(totalAmount).toLocaleString('en-IN'),
                            notes: vendorQuotationData?.notes || 'Vendor quotes attached for approval'
                        },
                        summaryMessage: `Requisition approval requested for ${propertyName} (₹${Number(totalAmount).toLocaleString('en-IN')})`
                    });
                } catch (notifErr) {
                    console.error('[Approver Notification Dispatch Error]:', notifErr);
                }
            })();
        }

        // If status moved to ordered (PO Issued), notify Site Admin & Requester via Email & WhatsApp (Template 13D)
        if (updateStatus === 'ordered' && poInfoData) {
            const monthName = MONTH_NAMES[(existing.requisition_month || 1) - 1];
            const propertyName = propertyObj?.name || 'Site Property';
            const floorTag = existing.floor_tag && existing.floor_tag !== 'All Floors' ? ` (${existing.floor_tag})` : '';
            const propertyDisplay = `${propertyName}${floorTag}`;

            (async () => {
                try {
                    const contextualEmails: string[] = [];
                    if (uploaderObj?.email) contextualEmails.push(uploaderObj.email);

                    const emailResolution = await EmailRecipientResolver.resolveRecipients({
                        organizationId: existing.organization_id,
                        propertyId: existing.property_id,
                        featureKey: 'requisition_po_issued',
                        contextualEmails
                    });

                    if (emailResolution.enabled && emailResolution.emails.length > 0) {
                        // E-mail links cannot use a browser session: sign the stored link.
                        const poLink = poInfoData.file_url ? await signStorageUrl(poInfoData.file_url) : null;
                        await EmailService.sendGenericNotificationEmail({
                            emailTo: emailResolution.emails.join(', '),
                            subject: `[PO Issued] Monthly Requisition #${poInfoData.po_number} for ${propertyDisplay}`,
                            title: `Purchase Order Issued 🛒`,
                            htmlBody: `
                                <p>Hello,</p>
                                <p>The Purchase Order for the <b>${propertyDisplay}</b> (${monthName} ${existing.requisition_year}) monthly requisition has been officially issued to <b>${poInfoData.vendor_name}</b>.</p>
                                <ul>
                                    <li><b>PO Number:</b> #${poInfoData.po_number}</li>
                                    <li><b>Vendor:</b> ${poInfoData.vendor_name}</li>
                                    <li><b>Total Amount:</b> ₹${Number(poInfoData.total_po_amount).toLocaleString('en-IN')}</li>
                                    ${poInfoData.expected_delivery_date ? `<li><b>Expected Delivery:</b> ${poInfoData.expected_delivery_date}</li>` : ''}
                                    ${poLink ? `<li><b>PO Document:</b> <a href="${poLink}" target="_blank">Download PO</a></li>` : ''}
                                </ul>
                                <p>Items will be delivered to site as per schedule. Please conduct physical stock verification upon arrival.</p>
                            `
                        });
                    }

                    await WhatsAppEventProcessor.dispatch({
                        featureKey: 'requisition_po_issued',
                        templateEventKey: 'requisition_po_issued',
                        organizationId: existing.organization_id,
                        propertyId: existing.property_id,
                        entityId: existing.id,
                        contextualUserIds: { requesterId: existing.uploaded_by },
                        paramValues: {
                            user_name: uploaderObj?.full_name || 'Site Admin',
                            month: monthName,
                            year: String(existing.requisition_year || new Date().getFullYear()),
                            property: propertyDisplay,
                            vendor_name: poInfoData.vendor_name || 'Vendor',
                            po_number: poInfoData.po_number || 'PO-1001',
                            total_amount: Number(poInfoData.total_po_amount || 0).toLocaleString('en-IN')
                        },
                        summaryMessage: `PO #${poInfoData.po_number} issued to ${poInfoData.vendor_name} for ${propertyDisplay}`
                    });
                } catch (notifErr) {
                    console.error('[PO Notification Dispatch Error]:', notifErr);
                }
            })();
        }

        return NextResponse.json({
            success: true,
            requisition: {
                ...updatedRecord,
                property: propertyObj,
                uploader: uploaderObj,
                vendor_quotation: vendorQuotationData,
                approver_info: approverInfoData,
                po_info: poInfoData
            }
        });
    } catch (err: any) {
        console.error('[Requisition PATCH Server Error]:', err);
        return NextResponse.json({ error: 'Internal server error', details: err.message }, { status: 500 });
    }
}

export async function DELETE(
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const { id } = await params;
        if (!id) {
            return NextResponse.json({ error: 'Requisition ID is required' }, { status: 400 });
        }

        const supabase = await createClient();
        const { data: { user }, error: authError } = await supabase.auth.getUser();

        if (authError || !user) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        const adminSupabase = createAdminClient();

        // 1. Fetch existing requisition
        const { data: existing, error: fetchErr } = await adminSupabase
            .from('property_monthly_requisitions')
            .select('id, organization_id, property_id, uploaded_by, status, file_url')
            .eq('id', id)
            .maybeSingle();

        if (fetchErr || !existing) {
            return NextResponse.json({ error: 'Requisition not found' }, { status: 404 });
        }

        // 2. Robust Permission check: Requester OR Org Role OR Property Role
        let isAuthorized = existing.uploaded_by === user.id;

        if (!isAuthorized) {
            const userMetaRole = (user.user_metadata?.role || '').toLowerCase();
            if (userMetaRole === 'org_super_admin' || userMetaRole === 'master_admin' || userMetaRole.includes('procurement') || userMetaRole.includes('admin')) {
                isAuthorized = true;
            }
        }

        if (!isAuthorized && existing.organization_id) {
            const { data: orgMem } = await adminSupabase
                .from('organization_memberships')
                .select('role')
                .eq('organization_id', existing.organization_id)
                .eq('user_id', user.id)
                .maybeSingle();

            const orgRole = (orgMem?.role || '').toLowerCase();
            if (orgRole === 'org_super_admin' || orgRole === 'master_admin' || orgRole.includes('procurement') || orgRole.includes('admin')) {
                isAuthorized = true;
            }
        }

        if (!isAuthorized && existing.property_id) {
            const { data: propMem } = await adminSupabase
                .from('property_memberships')
                .select('role')
                .eq('property_id', existing.property_id)
                .eq('user_id', user.id)
                .maybeSingle();

            const propRole = (propMem?.role || '').toLowerCase();
            if (propRole.includes('admin') || propRole.includes('manager')) {
                isAuthorized = true;
            }
        }

        if (!isAuthorized) {
            return NextResponse.json({
                error: 'Forbidden: Only the original requester or administrators can delete this requisition.'
            }, { status: 403 });
        }

        // 3. Delete from database
        const { error: deleteErr } = await adminSupabase
            .from('property_monthly_requisitions')
            .delete()
            .eq('id', id);

        if (deleteErr) {
            console.error('Error deleting requisition:', deleteErr);
            return NextResponse.json({ error: deleteErr.message }, { status: 500 });
        }

        // 4. Clean up uploaded storage file if exists
        if (existing.file_url && existing.file_url.includes('procurement_requisitions')) {
            try {
                const parts = existing.file_url.split('/procurement_requisitions/');
                if (parts[1]) {
                    const storagePath = decodeURIComponent(parts[1]);
                    await adminSupabase.storage.from('procurement_requisitions').remove([storagePath]);
                }
            } catch (storageErr) {
                console.warn('Storage cleanup warning:', storageErr);
            }
        }

        return NextResponse.json({
            success: true,
            message: 'Requisition deleted successfully'
        });
    } catch (err: any) {
        console.error('[Requisition DELETE Server Error]:', err);
        return NextResponse.json({ error: 'Internal server error', details: err.message }, { status: 500 });
    }
}
