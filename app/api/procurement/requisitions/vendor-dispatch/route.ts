import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/frontend/utils/supabase/admin';
import { resolveCaller, isCallerError, forbidden, isInternalOrgMember } from '@/backend/lib/auth/callerAccess';
import { isProcurementAdmin } from '@/backend/lib/auth/procurementAccess';
import { generateVendorRequisitionWorkbook, type VendorDispatchSiteGroup } from '@/backend/lib/excel/requisitionExcelGenerator';
import { EmailService } from '@/backend/services/EmailService';
import { WhatsAppService } from '@/backend/services/WhatsAppService';

const MONTH_NAMES = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December',
];

const normalize = (s?: string | null) =>
    (s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

function parseItems(req: any): any[] {
    if (Array.isArray(req.items) && req.items.length > 0) return req.items;
    if (req.notes && typeof req.notes === 'string' && req.notes.trim().startsWith('{')) {
        try {
            const parsed = JSON.parse(req.notes);
            if (Array.isArray(parsed.items)) return parsed.items;
        } catch {
            // ignore
        }
    }
    return [];
}

export async function GET(request: NextRequest) {
    try {
        const { searchParams } = new URL(request.url);
        const organizationId = searchParams.get('organization_id');
        const month = Number(searchParams.get('month')) || (new Date().getMonth() + 1);
        const year = Number(searchParams.get('year')) || new Date().getFullYear();

        if (!organizationId) {
            return NextResponse.json({ error: 'organization_id is required' }, { status: 400 });
        }

        const caller = await resolveCaller(request);
        if (isCallerError(caller)) return caller;
        if (!(await isInternalOrgMember(caller, organizationId))) {
            return forbidden('Forbidden: no access to this organization');
        }

        const admin = createAdminClient();

        const [
            { data: requisitions, error: reqErr },
            { data: catalog, error: catErr },
            { data: vendors, error: venErr },
            { data: dispatches },
        ] = await Promise.all([
            admin
                .from('property_monthly_requisitions')
                .select('id, property_id, floor_tag, status, notes, property:properties!property_id(id, name)')
                .eq('organization_id', organizationId)
                .eq('requisition_month', month)
                .eq('requisition_year', year)
                .in('status', ['submitted', 'pending_approval', 'approved', 'ordered']),
            admin
                .from('procurement_catalog')
                .select('id, name, category, brand, color_size_details, unit, assigned_vendor_ids')
                .eq('organization_id', organizationId)
                .eq('is_active', true),
            admin
                .from('vendor_profiles')
                .select('id, vendor_name, contact_name, contact_email, contact_phone, whatsapp_number, is_active')
                .eq('organization_id', organizationId)
                .eq('is_active', true)
                .order('vendor_name', { ascending: true }),
            admin
                .from('requisition_vendor_dispatches')
                .select('*')
                .eq('organization_id', organizationId)
                .eq('requisition_month', month)
                .eq('requisition_year', year)
                .order('sent_at', { ascending: false }),
        ]);

        if (reqErr) throw reqErr;
        if (catErr) throw catErr;
        if (venErr) throw venErr;

        const catalogById = new Map<string, any>();
        const catalogByName = new Map<string, any>();
        for (const c of catalog || []) {
            catalogById.set(c.id, c);
            catalogByName.set(normalize(c.name), c);
        }

        const vendorMap = new Map<string, any>();
        for (const v of vendors || []) vendorMap.set(v.id, v);

        const lastDispatchByVendor = new Map<string, any>();
        for (const d of dispatches || []) {
            if (!lastDispatchByVendor.has(d.vendor_id)) {
                lastDispatchByVendor.set(d.vendor_id, d);
            }
        }

        // Group requisition items by Vendor -> Site
        const vendorBuckets = new Map<string, Map<string, { property_id: string; site_name: string; requisition_id: string; status: string; items: any[] }>>();
        const unassignedItems: any[] = [];

        for (const req of requisitions || []) {
            const propName = (req.property as any)?.name || 'Site';
            const siteName = req.floor_tag && req.floor_tag !== 'All Floors'
                ? `${propName} (${req.floor_tag})`
                : propName;

            const items = parseItems(req);
            for (const item of items) {
                const qty = Number(item.requested_qty ?? item.qty ?? 0) || 0;
                if (qty <= 0) continue;

                const catItem =
                    (item.catalog_id && catalogById.get(item.catalog_id)) ||
                    catalogByName.get(normalize(item.name || item.item_name));

                const assignedIds: string[] = (catItem?.assigned_vendor_ids || []).filter((vid: string) => vendorMap.has(vid));

                const formattedItem = {
                    catalog_id: catItem?.id || item.catalog_id || null,
                    category: item.category || catItem?.category || 'HK',
                    name: item.name || item.item_name || catItem?.name || 'Item',
                    brand: item.brand || catItem?.brand || '',
                    details: item.details || catItem?.color_size_details || '',
                    qty,
                    uom: item.unit || item.uom || catItem?.unit || 'pcs',
                };

                if (assignedIds.length === 0) {
                    unassignedItems.push({ ...formattedItem, property_id: req.property_id, site_name: siteName, requisition_id: req.id });
                    continue;
                }

                for (const vid of assignedIds) {
                    if (!vendorBuckets.has(vid)) vendorBuckets.set(vid, new Map());
                    const siteMap = vendorBuckets.get(vid)!;
                    const siteKey = `${req.property_id}_${req.floor_tag || 'All Floors'}`;
                    if (!siteMap.has(siteKey)) {
                        siteMap.set(siteKey, {
                            property_id: req.property_id,
                            site_name: siteName,
                            requisition_id: req.id,
                            status: req.status,
                            items: [],
                        });
                    }
                    siteMap.get(siteKey)!.items.push({ ...formattedItem });
                }
            }
        }

        const vendorGroups = Array.from(vendorBuckets.entries()).map(([vid, siteMap]) => ({
            vendor: vendorMap.get(vid),
            sites: Array.from(siteMap.values()),
            last_dispatch: lastDispatchByVendor.get(vid) || null,
        }));

        return NextResponse.json({
            month,
            year,
            approved_requisitions_count: (requisitions || []).length,
            vendor_groups: vendorGroups,
            all_vendors: vendors || [],
            unassigned_items: unassignedItems,
        });
    } catch (err: any) {
        console.error('[Vendor Dispatch GET]', err);
        return NextResponse.json({ error: err.message || 'Internal server error' }, { status: 500 });
    }
}

export async function POST(request: NextRequest) {
    try {
        const body = await request.json();
        const {
            organization_id,
            vendor_id,
            month,
            year,
            sites,
            send_email = true,
            send_whatsapp = true,
            download_only = false,
        } = body as {
            organization_id: string;
            vendor_id: string;
            month: number;
            year: number;
            sites: Array<VendorDispatchSiteGroup & { requisition_id?: string }>;
            send_email?: boolean;
            send_whatsapp?: boolean;
            download_only?: boolean;
        };

        if (!organization_id || !vendor_id || !Array.isArray(sites) || sites.length === 0) {
            return NextResponse.json({ error: 'organization_id, vendor_id, and sites are required' }, { status: 400 });
        }

        const caller = await resolveCaller(request);
        if (isCallerError(caller)) return caller;
        if (!isProcurementAdmin(caller, organization_id)) {
            return forbidden('Forbidden: procurement or admin access is required');
        }

        const admin = createAdminClient();
        const { data: vendor, error: vErr } = await admin
            .from('vendor_profiles')
            .select('id, vendor_name, contact_name, contact_email, contact_phone, whatsapp_number')
            .eq('id', vendor_id)
            .eq('organization_id', organization_id)
            .maybeSingle();

        if (vErr) throw vErr;
        if (!vendor) return NextResponse.json({ error: 'Vendor not found' }, { status: 404 });

        const monthName = MONTH_NAMES[(month || 1) - 1] || 'Month';
        const buffer = await generateVendorRequisitionWorkbook(vendor.vendor_name, sites, {
            monthName,
            year,
        });

        const safeVendor = vendor.vendor_name.replace(/[^a-zA-Z0-9._-]/g, '_');
        const filename = `Requisition_${safeVendor}_${monthName}_${year}.xlsx`;

        if (download_only) {
            return new NextResponse(new Uint8Array(buffer), {
                status: 200,
                headers: {
                    'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
                    'Content-Disposition': `attachment; filename="${filename}"`,
                },
            });
        }

        // Upload Excel to storage so both Email & WhatsApp have a shareable attachment
        const storagePath = `${organization_id}/vendor_dispatches/${year}_${month}/${Date.now()}_${filename}`;
        const { data: upData, error: upErr } = await admin.storage
            .from('procurement_requisitions')
            .upload(storagePath, buffer, {
                contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
                upsert: true,
            });
        if (upErr || !upData) throw upErr || new Error('Failed to upload vendor Excel');

        const excelUrl = admin.storage.from('procurement_requisitions').getPublicUrl(upData.path).data.publicUrl;

        let emailStatus = 'skipped';
        let emailError: string | null = null;
        if (send_email) {
            if (!vendor.contact_email) {
                emailStatus = 'skipped_no_email';
            } else {
                try {
                    const totalItemsCount = sites.reduce((sum, s) => sum + (s.items?.length || 0), 0);
                    const siteRowsHtml = sites
                        .map(
                            (s, idx) => `
                            <tr>
                                <td style="padding: 8px 12px; border-bottom: 1px solid #e2e8f0; color: #64748b; font-size: 13px;">${idx + 1}</td>
                                <td style="padding: 8px 12px; border-bottom: 1px solid #e2e8f0; color: #0f172a; font-weight: 600; font-size: 13px;">${s.site_name}</td>
                                <td style="padding: 8px 12px; border-bottom: 1px solid #e2e8f0; color: #334155; text-align: right; font-size: 13px;">${s.items?.length || 0} item(s)</td>
                            </tr>`
                        )
                        .join('');

                    const html = `
                        <div style="font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; max-width: 620px; margin: 0 auto; color: #1e293b; background-color: #ffffff; padding: 24px; border: 1px solid #e2e8f0; border-radius: 12px;">
                            <div style="border-bottom: 2px solid #0284c7; padding-bottom: 14px; margin-bottom: 20px;">
                                <h2 style="color: #0f172a; margin: 0; font-size: 20px;">Monthly Material Requisition — ${monthName} ${year}</h2>
                                <p style="color: #64748b; font-size: 13px; margin: 4px 0 0 0;">Autopilot Offices · Procurement Dispatch</p>
                            </div>

                            <p style="font-size: 14px; line-height: 1.6; margin: 0 0 14px 0;">
                                Dear <strong>${vendor.contact_name || vendor.vendor_name}</strong>,
                            </p>
                            <p style="font-size: 14px; line-height: 1.6; color: #334155; margin: 0 0 18px 0;">
                                Please find attached the approved monthly material requisition workbook (<code>${filename}</code>) for <strong>${monthName} ${year}</strong> covering <strong>${sites.length}</strong> site(s) and <strong>${totalItemsCount}</strong> line item(s). Each site is organized into its own worksheet tab inside the attached Excel file.
                            </p>

                            <table style="width: 100%; border-collapse: collapse; border: 1px solid #e2e8f0; border-radius: 8px; overflow: hidden; margin-bottom: 20px;">
                                <thead>
                                    <tr style="background-color: #f1f5f9;">
                                        <th style="padding: 8px 12px; text-align: left; font-size: 12px; color: #475569; border-bottom: 1px solid #e2e8f0; width: 40px;">#</th>
                                        <th style="padding: 8px 12px; text-align: left; font-size: 12px; color: #475569; border-bottom: 1px solid #e2e8f0;">Site / Property</th>
                                        <th style="padding: 8px 12px; text-align: right; font-size: 12px; color: #475569; border-bottom: 1px solid #e2e8f0;">Items</th>
                                    </tr>
                                </thead>
                                <tbody>${siteRowsHtml}</tbody>
                            </table>

                            <div style="text-align: center; margin: 22px 0;">
                                <a href="${excelUrl}" style="display: inline-block; background-color: #0284c7; color: #ffffff; text-decoration: none; font-weight: 700; padding: 11px 24px; border-radius: 8px; font-size: 13px;">
                                    Download Requisition Excel (.xlsx)
                                </a>
                            </div>

                            <p style="font-size: 12px; color: #64748b; border-top: 1px solid #e2e8f0; padding-top: 14px; margin: 0;">
                                Please reply to this email with your dispatch schedule and confirmation.
                            </p>
                        </div>
                    `;

                    const ok = await EmailService.sendEmail({
                        to: vendor.contact_email,
                        subject: `Approved Monthly Material Requisition — ${monthName} ${year} (${vendor.vendor_name})`,
                        html,
                        attachments: [
                            {
                                filename,
                                content: buffer,
                                contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
                            },
                        ],
                    });
                    emailStatus = ok ? 'sent' : 'failed';
                } catch (err: any) {
                    emailStatus = 'failed';
                    emailError = err?.message || 'Email send failed';
                }
            }
        }

        let whatsappStatus = 'skipped';
        let whatsappError: string | null = null;
        const waPhone = (vendor.whatsapp_number || vendor.contact_phone || '').trim();
        if (send_whatsapp) {
            if (!waPhone) {
                whatsappStatus = 'skipped_no_phone';
            } else {
                try {
                    const campaignName = process.env.AISENSY_VENDOR_REQUISITION_CAMPAIGN || 'vendor_monthly_requisition_v1';
                    const ok = await WhatsAppService.sendAsync(waPhone, {
                        message: `Monthly Requisition (${monthName} ${year}) for ${vendor.vendor_name} across ${sites.length} site(s): ${excelUrl}`,
                        mediaUrl: excelUrl,
                        mediaType: 'document',
                        mediaFilename: filename,
                        moduleName: 'procurement',
                        templateName: campaignName,
                        templateParams: [
                            vendor.contact_name || vendor.vendor_name,
                            `${monthName} ${year}`,
                            String(sites.length),
                            excelUrl,
                        ],
                    });
                    whatsappStatus = ok ? 'sent' : 'failed';
                } catch (err: any) {
                    whatsappStatus = 'failed';
                    whatsappError = err?.message || 'WhatsApp send failed';
                }
            }
        }

        const requisitionIds = Array.from(new Set(sites.map(s => s.requisition_id).filter(Boolean) as string[]));

        await admin.from('requisition_vendor_dispatches').insert({
            organization_id,
            vendor_id,
            requisition_month: month,
            requisition_year: year,
            requisition_ids: requisitionIds,
            excel_file_url: excelUrl,
            excel_file_name: filename,
            email_status: emailStatus,
            whatsapp_status: whatsappStatus,
            email_error: emailError,
            whatsapp_error: whatsappError,
            payload: { sites },
            sent_by: caller.userId,
        });

        return NextResponse.json({
            success: true,
            excel_url: excelUrl,
            excel_filename: filename,
            email_status: emailStatus,
            whatsapp_status: whatsappStatus,
            email_error: emailError,
            whatsapp_error: whatsappError,
        });
    } catch (err: any) {
        console.error('[Vendor Dispatch POST]', err);
        return NextResponse.json({ error: err.message || 'Internal server error' }, { status: 500 });
    }
}
