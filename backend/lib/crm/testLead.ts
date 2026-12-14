const TEST_CAMPAIGN_WORD_RE = /(?:^|[^a-z0-9])(test|testing|sandbox)(?:$|[^a-z0-9])/i;

export interface CrmLeadTestCandidate {
    campaign?: string | null;
    company_name?: string | null;
    email?: string | null;
    contact_number?: string | number | null;
}

/**
 * Returns true for sandbox/test CRM leads without false-matching substrings like "Latest".
 */
export function isTestCrmLead(leadData: CrmLeadTestCandidate): boolean {
    return (
        TEST_CAMPAIGN_WORD_RE.test(leadData.campaign || '') ||
        (leadData.company_name || '').toLowerCase().includes('test sandbox') ||
        leadData.email === 'test@autopilotoffices.com' ||
        Boolean(leadData.contact_number && String(leadData.contact_number).includes('7028232515'))
    );
}
