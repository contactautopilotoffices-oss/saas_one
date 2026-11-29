'use client';

import { useEffect, useState } from 'react';
import { DEFAULT_SOURCES } from '@/backend/lib/candidates/outreach-settings';
import { api, qs } from './api';

export function useRecruitmentSources(orgId: string) {
    const [state, setState] = useState({ orgId, sources: DEFAULT_SOURCES, error: '' });
    useEffect(() => {
        const ctrl = new AbortController();
        void api<{ settings: { sources: Record<string, string> } }>(`/api/candidates/outreach/settings${qs({ orgId })}`, { signal: ctrl.signal }).then(res => {
            if (!ctrl.signal.aborted) setState(res.ok
                ? { orgId, sources: res.data.settings?.sources ?? DEFAULT_SOURCES, error: '' }
                : { orgId, sources: DEFAULT_SOURCES, error: 'Source categories could not be loaded. Refresh before choosing a source.' });
        });
        return () => ctrl.abort();
    }, [orgId]);
    return state.orgId === orgId ? state : { sources: DEFAULT_SOURCES, error: '' };
}
