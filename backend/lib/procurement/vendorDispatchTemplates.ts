export interface VendorDispatchTemplateSite {
    site_name: string;
    items: Array<unknown>;
}

export const VENDOR_WHATSAPP_CAMPAIGN_NAME =
    process.env.AISENSY_VENDOR_REQUISITION_CAMPAIGN || 'vendor_monthly_requisition_v1';

/**
 * Meta / AiSensy approved WhatsApp Utility Template specification:
 *   Campaign Name : vendor_monthly_requisition_v1 (or AISENSY_VENDOR_REQUISITION_CAMPAIGN)
 *   Header Type   : DOCUMENT
 *   Body          :
 *     Hello {{1}},
 *     Please find attached the approved Monthly Material Requisition for {{2}} covering {{3}} site(s).
 *     Direct Excel download link: {{4}}
 *     Kindly confirm receipt and share your dispatch schedule.
 */
export function buildVendorDispatchWhatsAppPayload(params: {
    vendorContactName: string;
    monthName: string;
    year: number;
    siteCount: number;
    excelUrl: string;
    filename: string;
}) {
    const periodLabel = `${params.monthName} ${params.year}`;
    const fallbackMessage =
        `Hello ${params.vendorContactName},\n` +
        `Please find attached the approved Monthly Material Requisition for ${periodLabel} covering ${params.siteCount} site(s).\n` +
        `Download Excel: ${params.excelUrl}\n` +
        `Kindly confirm receipt and share your dispatch schedule.`;

    return {
        campaignName: VENDOR_WHATSAPP_CAMPAIGN_NAME,
        mediaUrl: params.excelUrl,
        mediaType: 'document' as const,
        mediaFilename: params.filename,
        fallbackMessage,
        templateParams: [
            params.vendorContactName,
            periodLabel,
            String(params.siteCount),
            params.excelUrl,
        ],
    };
}

export function buildVendorDispatchEmailTemplate(params: {
    vendorContactName: string;
    vendorName: string;
    monthName: string;
    year: number;
    filename: string;
    excelUrl: string;
    sites: VendorDispatchTemplateSite[];
}): { subject: string; html: string } {
    const totalItemsCount = params.sites.reduce((sum, s) => sum + (s.items?.length || 0), 0);
    const siteRowsHtml = params.sites
        .map(
            (s, idx) => `
            <tr>
                <td style="padding: 8px 12px; border-bottom: 1px solid #e2e8f0; color: #64748b; font-size: 13px;">${idx + 1}</td>
                <td style="padding: 8px 12px; border-bottom: 1px solid #e2e8f0; color: #0f172a; font-weight: 600; font-size: 13px;">${s.site_name}</td>
                <td style="padding: 8px 12px; border-bottom: 1px solid #e2e8f0; color: #334155; text-align: right; font-size: 13px;">${s.items?.length || 0} item(s)</td>
            </tr>`
        )
        .join('');

    const subject = `Approved Monthly Material Requisition — ${params.monthName} ${params.year} (${params.vendorName})`;
    const html = `
        <div style="font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; max-width: 620px; margin: 0 auto; color: #1e293b; background-color: #ffffff; padding: 24px; border: 1px solid #e2e8f0; border-radius: 12px;">
            <div style="border-bottom: 2px solid #0284c7; padding-bottom: 14px; margin-bottom: 20px;">
                <h2 style="color: #0f172a; margin: 0; font-size: 20px;">Monthly Material Requisition — ${params.monthName} ${params.year}</h2>
                <p style="color: #64748b; font-size: 13px; margin: 4px 0 0 0;">Autopilot Offices · Procurement Dispatch</p>
            </div>

            <p style="font-size: 14px; line-height: 1.6; margin: 0 0 14px 0;">
                Dear <strong>${params.vendorContactName}</strong>,
            </p>
            <p style="font-size: 14px; line-height: 1.6; color: #334155; margin: 0 0 18px 0;">
                Please find attached the approved monthly material requisition workbook (<code>${params.filename}</code>) for <strong>${params.monthName} ${params.year}</strong> covering <strong>${params.sites.length}</strong> site(s) and <strong>${totalItemsCount}</strong> line item(s). Each site is organized into its own worksheet tab inside the attached Excel file.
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
                <a href="${params.excelUrl}" style="display: inline-block; background-color: #0284c7; color: #ffffff; text-decoration: none; font-weight: 700; padding: 11px 24px; border-radius: 8px; font-size: 13px;">
                    Download Requisition Excel (.xlsx)
                </a>
            </div>

            <p style="font-size: 12px; color: #64748b; border-top: 1px solid #e2e8f0; padding-top: 14px; margin: 0;">
                Please reply to this email with your dispatch schedule and confirmation.
            </p>
        </div>
    `;

    return { subject, html };
}
