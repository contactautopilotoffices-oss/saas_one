/**
 * Monthly reimbursement claim notifications: the AiSensy campaigns (WhatsApp) and the built-in
 * emails for each Omnichannel event. Shared by the notification workers and the settings screen.
 */

/** Short human reference for a claim, e.g. RC-202612-3F9A1C (month is YYYY-MM or a YYYY-MM-DD date). */
export const claimRef = (month: string, claimId: string) =>
    `RC-${month.slice(0, 7).replace('-', '')}-${claimId.replace(/-/g, '').slice(0, 6).toUpperCase()}`;

export const REIMB_EVENTS = [
    { key: 'reimbursement_claim_submitted', name: 'Claim submitted' },
    { key: 'reimbursement_claim_approved', name: 'Claim approved' },
    { key: 'reimbursement_claim_rejected', name: 'Claim rejected' },
    { key: 'reimbursement_claim_paid', name: 'Claim paid' },
    { key: 'reimbursement_claim_evidence_requested', name: 'Expense evidence requested' },
    { key: 'reimbursement_claim_evidence_provided', name: 'Expense evidence uploaded' },
] as const;

/**
 * Live AiSensy API campaigns. The params order matches the {{1}}, {{2}}… order of each approved
 * template; user_name ({{1}}) is filled with each recipient's own name.
 * Button: AiSensy numbers the dynamic URL button variable after the body variables ({{n+1}}), so the
 * last param, claim_path, is the button value. Set each template's button URL in AiSensy to
 * https://<app domain>/{{n+1}}; claim_path is "<org id>/reimbursements?claim_month=…&claim_id=…".
 *   reimb_submitted_v1      Hello {{1}}, … submitted by {{2}} under reference {{3}} for a total amount of {{4}} …
 *   reimb_action_update_v1  Hello {{1}}, … update on your reimbursement claim {{2}}. The transaction item "{{3}}" has been marked as {{4}}. Approver remark: {{5}} …
 *   reimb_paid_v1           Hello {{1}}, your approved reimbursement claim {{2}} for a total amount of {{3}} has been processed and paid on {{4}}. Bank UTR reference number: {{5}} …
 *   reimb_bill_resubmitted_v1 is not used: monthly claims have no bill-resubmission step.
 */
const ACTION_UPDATE = { campaign_name: 'reimb_action_update_v1', params: ['user_name', 'claim_ref', 'item', 'status', 'remarks', 'claim_path'] };
export const REIMB_WHATSAPP_TEMPLATES: Record<string, { campaign_name: string; params: string[] }> = {
    reimbursement_claim_submitted: { campaign_name: 'reimb_submitted_v1', params: ['user_name', 'employee_name', 'claim_ref', 'total_amount', 'claim_path'] },
    reimbursement_claim_approved: ACTION_UPDATE,
    reimbursement_claim_rejected: ACTION_UPDATE,
    reimbursement_claim_paid: { campaign_name: 'reimb_paid_v1', params: ['user_name', 'claim_ref', 'total_amount', 'paid_date', 'utr', 'claim_path'] },
    // Owner 2026-12-11: no template of their own; reimb_action_update_v1 reads "item … marked as Documents requested /
    // Documents uploaded", with the approver's note as the remark (backend/services/ReimbursementNotificationService.ts evidenceDetails).
    reimbursement_claim_evidence_requested: ACTION_UPDATE,
    reimbursement_claim_evidence_provided: ACTION_UPDATE,
};

export const REIMB_EMAIL_VARIABLES = [
    'user_name', 'employee_name', 'manager_name', 'claim_ref', 'month', 'expense_count', 'item', 'total_amount',
    'status', 'remarks', 'paid_date', 'utr', 'link', 'claim_path',
] as const;
export type ReimbVariables = Record<(typeof REIMB_EMAIL_VARIABLES)[number], string>;

const card = (accent: string, heading: string, intro: string, rows: Array<[string, string]>, button: string) =>
    `<div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto;color:#1e293b;line-height:1.5">`
    + `<div style="background:${accent};padding:20px 24px;border-radius:8px 8px 0 0;color:#fff"><h2 style="margin:0;font-size:20px">${heading}</h2>`
    + `<p style="margin:4px 0 0;font-size:13px;opacity:.9">Reimbursements · {{month}}</p></div>`
    + `<div style="padding:24px;border:1px solid #e2e8f0;border-top:none;border-radius:0 0 8px 8px;background:#fff">`
    + `<p>Hello <strong>{{user_name}}</strong>,</p><p>${intro}</p>`
    + `<table style="width:100%;border-collapse:collapse;margin:16px 0;background:#f8fafc;border-radius:6px">`
    + rows.map(([label, value], i) => `<tr><td style="padding:10px 14px;${i < rows.length - 1 ? 'border-bottom:1px solid #e2e8f0;' : ''}font-size:13px;color:#64748b;width:40%">${label}</td>`
        + `<td style="padding:10px 14px;${i < rows.length - 1 ? 'border-bottom:1px solid #e2e8f0;' : ''}font-size:13px;font-weight:bold">${value}</td></tr>`).join('')
    + `</table><p style="margin:24px 0"><a href="{{link}}" style="display:inline-block;padding:12px 22px;background:${accent};color:#fff;text-decoration:none;border-radius:6px;font-weight:bold">${button}</a></p>`
    + `<p style="font-size:12px;color:#94a3b8">You are receiving this because of your organization's notification settings.</p></div></div>`;

export const REIMB_EMAIL_TEMPLATES: Record<string, { subject: string; html: string }> = {
    reimbursement_claim_submitted: {
        subject: 'Reimbursement claim {{claim_ref}} to review: {{employee_name}} · {{total_amount}}',
        html: card('#4f46e5', 'Claim awaiting approval', '<strong>{{employee_name}}</strong> has submitted a monthly reimbursement claim for your approval.',
            [['Reference', '{{claim_ref}}'], ['Employee', '{{employee_name}}'], ['Month', '{{month}}'], ['Expenses', '{{expense_count}}'], ['Total', '{{total_amount}}'], ['Approver', '{{manager_name}}']], 'Review claim'),
    },
    reimbursement_claim_approved: {
        subject: 'Reimbursement claim approved: {{employee_name}} · {{month}} · {{total_amount}}',
        html: card('#0284c7', 'Claim approved', 'The {{month}} reimbursement claim of <strong>{{employee_name}}</strong> was approved by {{manager_name}} and is ready for payment.',
            [['Reference', '{{claim_ref}}'], ['Employee', '{{employee_name}}'], ['Month', '{{month}}'], ['Total', '{{total_amount}}'], ['Approved by', '{{manager_name}}']], 'View claim'),
    },
    reimbursement_claim_rejected: {
        subject: 'Reimbursement claim rejected: {{month}} · {{total_amount}}',
        html: card('#e11d48', 'Claim rejected', 'The {{month}} reimbursement claim of <strong>{{employee_name}}</strong> was rejected by {{manager_name}}.',
            [['Reference', '{{claim_ref}}'], ['Employee', '{{employee_name}}'], ['Month', '{{month}}'], ['Total', '{{total_amount}}'], ['Rejected by', '{{manager_name}}'], ['Reason', '{{remarks}}']], 'View claim'),
    },
    reimbursement_claim_paid: {
        subject: 'Reimbursement paid: {{month}} · {{total_amount}}',
        html: card('#059669', 'Claim paid', 'The {{month}} reimbursement claim of <strong>{{employee_name}}</strong> has been paid.',
            [['Reference', '{{claim_ref}}'], ['Employee', '{{employee_name}}'], ['Month', '{{month}}'], ['Amount paid', '{{total_amount}}'], ['Paid on', '{{paid_date}}'], ['UTR', '{{utr}}']], 'View claim'),
    },
    reimbursement_claim_evidence_requested: {
        subject: 'Supporting documents requested for {{claim_ref}}',
        html: card('#4f46e5', 'Supporting documents requested', 'Open your reimbursement claim to read the approver’s notes and upload the requested documents.',
            [['Reference', '{{claim_ref}}'], ['Expenses', '{{expense_count}}']], 'Open claim'),
    },
    reimbursement_claim_evidence_provided: {
        subject: 'Supporting documents uploaded for {{claim_ref}}',
        html: card('#0284c7', 'Supporting documents uploaded', '<strong>{{employee_name}}</strong> uploaded supporting documents for your review.',
            [['Reference', '{{claim_ref}}'], ['Expenses', '{{expense_count}}']], 'Review claim'),
    },
};

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]!));

/** Fills {{variables}} in an org's custom email (if any) or the built-in one. Unknown variables are left blank. */
export function renderReimbEmail(feature: string, vars: ReimbVariables, custom?: { subject?: string; html?: string } | null) {
    const base = REIMB_EMAIL_TEMPLATES[feature];
    const fill = (source: string, escape: boolean) => source.replace(/{{\s*([a-z_]+)\s*}}/g, (_, key: string) => {
        const value = (vars as Record<string, string>)[key] ?? '';
        return escape ? escapeHtml(value) : value;
    });
    const subject = fill(custom?.subject?.trim() || base.subject, false).replace(/[\r\n]+/g, ' ');
    const html = fill(custom?.html?.trim() || base.html, true);
    return { subject, html };
}
