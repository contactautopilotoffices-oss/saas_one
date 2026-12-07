import type { DirectorItem } from '@/backend/lib/candidates/director';
import type { RecruitmentDashboard } from '@/backend/lib/candidates/types';
import { api } from './api';

export function databaseOverviewRows(data: Pick<RecruitmentDashboard, 'database' | 'metrics'>) {
    return [['Total candidates', 'Added this month', 'Database reuse (%)'],
        [data.database?.total ?? null, data.database?.addedThisMonth ?? null, data.metrics?.databaseReuse.ratePct ?? null]];
}

export function approvalRows(inbox: DirectorItem[], now = Date.now()) {
    return [['Type', 'Title', 'Department', 'Property', 'Requester', 'Reason', 'Waiting since', 'Hours waiting'],
        ...inbox.map(i => [i.kind, i.title, i.department, i.property, i.owner, i.reason, i.since,
            Math.max(0, Math.floor((now - Date.parse(i.since)) / 3600000))])];
}

export async function exportWorkbook(orgId: string, filename: string, rows: (string | number | null)[][], onError: (message: string) => void) {
    try {
        const XLSX = await import('xlsx');
        const workbook = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(rows), 'Report');
        const result = await api('/api/candidates/audit', { json: { orgId, action: 'export', what: filename, count: rows.length - 1 } });
        if (!result.ok) { onError(result.error); return; }
        XLSX.writeFile(workbook, filename);
    } catch { onError('The Excel workbook could not be downloaded.'); }
}
