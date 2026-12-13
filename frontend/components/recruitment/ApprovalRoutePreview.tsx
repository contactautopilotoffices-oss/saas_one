'use client';

import { useState } from 'react';
import { APPROVAL_LEVEL_LABELS, type ApprovalRoute } from '@/backend/lib/candidates/types';
import { api, qs } from '../candidates/api';

export function ApprovalRoutePreview({ route }: { route: ApprovalRoute }) {
    return <section aria-label="Planned approval route" className="rounded-xl border p-3 text-sm">
        <strong>Requisition approval route</strong>
        <ol className="mt-2 flex flex-wrap gap-3">{route.steps.map(s =>
            <li key={s.level}>{s.name} · {APPROVAL_LEVEL_LABELS[s.level]}{s.level === 'director' && ' (only if required)'}</li>
        )}{!route.steps.some(s => s.level === 'director') && <li>Director · configure if budget approval is required</li>}</ol>
    </section>;
}

export function EmployeeApprovalPreview({ orgId, employee }: { orgId: string; employee: string }) {
    const [route, setRoute] = useState<ApprovalRoute>();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    async function preview() {
        setBusy(true);
        const result = await api<ApprovalRoute>(`/api/recruitment/hierarchy${qs({ orgId, employee })}`);
        if (result.ok) setRoute(result.data);
        else setError(result.error);
        setBusy(false);
    }
    return route ? <ApprovalRoutePreview route={route} /> : <div>
        <button type="button" disabled={busy} onClick={preview} className="rounded-lg border px-3 py-2 text-sm">{busy ? 'Loading route…' : 'Preview requisition approval route'}</button>
        {error && <p role="status" className="mt-1 text-sm">{error}</p>}
    </div>;
}
