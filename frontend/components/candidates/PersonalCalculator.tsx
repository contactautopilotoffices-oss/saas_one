'use client';

import { useState } from 'react';
import { useAuth } from '@/frontend/context/AuthContext';
import { SalaryCalculator, salaryDraft } from './SalaryCalculator';
import { CTC_MODES, CTC_STATES, CTC_SKILLS } from '@/backend/lib/candidates/ctc-calculator';
import { Dialog } from './ui';

export function PersonalCalculator({ orgId, onClose }: { orgId: string; onClose: () => void }) {
    const { user } = useAuth();
    return <Dialog open onClose={onClose} labelId="personal-calculator" title="CTC calculator" size="xl">
        {user ? <Estimate key={orgId + user.id} storageKey={`recruitment:ctc:${orgId}:${user.id}`} /> : <p>Loading your draft…</p>}
    </Dialog>;
}

function Estimate({ storageKey }: { storageKey: string }) {
    const [draft, setDraft] = useState(() => {
        const initial = salaryDraft({});
        try {
            const saved = JSON.parse(localStorage.getItem(storageKey) || 'null');
            if (saved?.scenario && Object.hasOwn(CTC_MODES, saved.scenario.mode) && typeof saved.basicFloor === 'string' &&
                (saved.state === '' || CTC_STATES.includes(saved.state)) && (saved.skill === '' || CTC_SKILLS.includes(saved.skill))) return { ...initial, ...saved } as typeof initial;
        } catch { /* A new estimate is still available when storage is unavailable. */ }
        return initial;
    });
    const [error, setError] = useState(false);
    return <><p className="mb-3 text-sm" role="status">{error ? 'Browser storage is unavailable. This draft will be lost when closed.' : 'Your estimate is saved in this browser.'}</p>
        <SalaryCalculator approved={{}} draft={draft} onChange={next => {
            setDraft(next);
            try { localStorage.setItem(storageKey, JSON.stringify(next)); setError(false); } catch { setError(true); }
        }} /></>;
}
