'use client';

import { useEffect, useRef, useState } from 'react';
import { api, qs } from './api';
import { useAuth } from '@/frontend/context/AuthContext';
import { SalaryCalculator, salaryDraft } from './SalaryCalculator';
import { CTC_MODES, CTC_STATES, CTC_SKILLS } from '@/backend/lib/candidates/ctc-calculator';
import { Dialog } from './ui';

export function PersonalCalculator({ orgId, candidateId, onClose }: { orgId: string; candidateId?: string; onClose: () => void }) {
    const { user } = useAuth();
    if (candidateId) return <SharedEstimate key={orgId + candidateId} orgId={orgId} candidateId={candidateId} onClose={onClose} />;
    return <Dialog open onClose={onClose} labelId="personal-calculator" title="CTC calculator" size="xl">
        {user ? <Estimate key={orgId + user.id} storageKey={`recruitment:ctc:${orgId}:${user.id}`} /> : <p>Loading your draft…</p>}
    </Dialog>;
}

type Draft = ReturnType<typeof salaryDraft>;

function SharedEstimate({ orgId, candidateId, onClose }: { orgId: string; candidateId: string; onClose: () => void }) {
    const path = '/api/candidates/ctc-draft';
    const [draft, setDraft] = useState<Draft | null>(null);
    const [message, setMessage] = useState('Loading…');
    const [error, setError] = useState('');
    const [reload, setReload] = useState(0);
    const [conflict, setConflict] = useState(false);
    const version = useRef(0);
    const pending = useRef<Draft | null>(null);
    const saving = useRef<Promise<boolean> | null>(null);

    useEffect(() => {
        const ctrl = new AbortController();
        void api<{ version: number; draft: Draft | null }>(path + qs({ orgId, candidateId }), { signal: ctrl.signal }).then(result => {
            if (ctrl.signal.aborted) return;
            if (!result.ok) { setError(result.error); return; }
            const saved = result.data.draft;
            version.current = result.data.version;
            pending.current = null;
            setDraft(saved ? { ...saved, scenario: { ...saved.scenario, target: saved.scenario.target ?? NaN } } : salaryDraft({}));
            setError(''); setConflict(false); setMessage('');
        });
        return () => ctrl.abort();
    }, [orgId, candidateId, reload]);

    function save(): Promise<boolean> {
        if (saving.current) return saving.current;
        if (!pending.current) return Promise.resolve(true);
        setError(''); setMessage('Saving…');
        saving.current = (async () => {
            while (pending.current) {
                const next = pending.current;
                const res = await api<{ version: number }>(path, { method: 'PUT', timeoutMs: 15000,
                    json: { orgId, candidateId, version: version.current, draft: next } });
                if (!res.ok) { setError(res.error); setConflict(res.status === 409); return false; }
                version.current = res.data.version;
                if (pending.current === next) pending.current = null;
            }
            setMessage('Saved'); return true;
        })().finally(() => { saving.current = null; });
        return saving.current;
    }

    return <Dialog open onClose={async () => { if (!conflict && await save()) onClose(); }} labelId="shared-calculator" title="CTC calculator" size="xl">
        <p role="status" className="mb-2 text-sm">{error || message}</p>
        {error && <div className="mb-3 flex gap-3">
            {conflict || !draft ? <button type="button" onClick={() => setReload(value => value + 1)}>{conflict ? 'Discard my edits and reload' : 'Retry'}</button>
                : <button type="button" onClick={() => void save()}>Retry save</button>}
            {pending.current && <button type="button" onClick={onClose}>Discard my edits and close</button>}
        </div>}
        {draft && <fieldset disabled={conflict}><SalaryCalculator approved={{}} draft={draft} onChange={next => {
            pending.current = next; setDraft(next); void save();
        }} /></fieldset>}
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
