import type { CaseAction, LifecycleCase } from './lifecycle';

export const SETTLEMENT_READ_ROLES = ['hr_ops', 'hr_head', 'director', 'finance', 'accounts', 'accounts_manager'] as const;
const FINANCE_ROLES = ['finance', 'accounts', 'accounts_manager'];

export function settlementPermissions(roles: readonly string[]) {
    return {
        canReadSettlement: roles.some(role => (SETTLEMENT_READ_ROLES as readonly string[]).includes(role)),
        canManageSettlement: roles.some(role => role === 'hr_head' || role === 'hr_ops'),
        canConfirmPayment: roles.some(role => FINANCE_ROLES.includes(role)),
        canSetSettlementDeadline: roles.includes('hr_head'),
    };
}

export type SettlementPermissions = ReturnType<typeof settlementPermissions>;

export function canRunSettlementAction(action: CaseAction['action'], access: SettlementPermissions) {
    switch (action) {
        case 'asset_recovery':
        case 'settlement':
        case 'release':
        case 'draft_letter':
        case 'release_letter':
        case 'exit_letters':
            return access.canManageSettlement;
        case 'reopen_case':
        case 'settlement_deadline':
            return access.canSetSettlementDeadline;
        case 'paid':
            return access.canConfirmPayment;
        default:
            return true;
    }
}

export function visibleLifecycleCase(record: LifecycleCase, access: SettlementPermissions & { isHr: boolean; actor?: string }) {
    const pending = record.data.approval?.currentApproverId === access.actor && access.actor ? record.data.approval : undefined;
    const approval = pending && { ...pending, proposal: { ...pending.proposal,
        reason: pending.proposal.action === 'verification' ? 'HR holds the verification evidence.' : pending.proposal.reason } };
    if (record.kind === 'onboarding') {
        if (!access.isHr) return { ...record, history: [], data: { plannedDate: record.data.plannedDate, jobTitle: record.data.jobTitle,
            department: record.data.department, documents: {}, tasks: {}, approval } };
        return access.canManageSettlement ? record : { ...record, data: { ...record.data, letters: undefined } };
    }
    if (!access.isHr) {
        const { employeeCode, lastDay, requestedDate, deadlineDays, paidOn, clearance, settlement, assetRecoveries } = record.data;
        return { ...record, history: [], data: { employeeCode, requestedDate, lastDay, deadlineDays, paidOn, clearance,
            tasks: {}, ...(access.canReadSettlement ? { settlement, assetRecoveries } : {}), reason: '', approval } };
    }
    if (access.canReadSettlement) return access.canManageSettlement ? record : { ...record, data: { ...record.data, letters: undefined } };
    return {
        ...record,
        data: { ...record.data, letters: undefined, settlement: undefined, settlementHistory: undefined,
            approval: record.data.approval && (approval ?? { ...record.data.approval, proposal: { ...record.data.approval.proposal, reason: '' } }),
            assetRecoveries: record.data.assetRecoveries && Object.fromEntries(Object.entries(record.data.assetRecoveries)
                .map(([id, { title, status }]) => [id, { title, status }])) },
        history: record.history.map(({ action, at, by }) => ({ action, at, by })),
    };
}
