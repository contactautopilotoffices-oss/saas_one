'use client';

import { useRef, useState } from 'react';
import { api } from './api';
import { useUi } from './ui';

export interface ReviewerOption { id: string; name: string; department?: string | null; inactiveRole?: string; guest?: boolean; hasOrgRole?: boolean; accessBlocked?: boolean }

export function useReviewerAccess(orgId: string) {
    const { notify } = useUi();
    const [people, setPeople] = useState<ReviewerOption[] | null>(null);
    const [activating, setActivating] = useState(false);
    const pending = useRef(false);

    async function choose(person: ReviewerOption, select: () => void) {
        if (pending.current) return;
        if (person.accessBlocked) { notify('Ask HR to restore organization access for this employee.', 'error'); return; }
        if (!person.inactiveRole) { select(); return; }
        if (!window.confirm(`Reactivate organization access for ${person.name}? This restores their existing ${person.inactiveRole} role.`)) return;
        pending.current = true;
        setActivating(true);
        try {
            const result = await api('/api/users/approve', { json: { userId: person.id, organizationId: orgId, action: 'approve',
                organizationAccessOnly: true, expectedRole: person.inactiveRole } });
            if (!result.ok) { notify(result.error, 'error'); return; }
            setPeople(current => current?.map(p => p.id === person.id ? { ...p, inactiveRole: undefined } : p) ?? null);
            select();
        } finally {
            pending.current = false;
            setActivating(false);
        }
    }
    return { people, setPeople, activating, choose };
}
