'use client';

import { useEffect, useRef, useState } from 'react';
import type { CandidateRecord } from '@/backend/lib/candidates/types';
import { api, qs } from './api';
import CandidateDetails from './CandidateDetails';
import RecordForm from './RecordForm';
import { useUi } from './ui';

export function useCandidateProfile(orgId: string, onChanged?: () => void) {
    const { notify, reportError } = useUi();
    const [profile, setProfile] = useState<{ record: CandidateRecord; positionId?: string } | null>(null);
    const [editing, setEditing] = useState(false);
    const lookup = useRef<AbortController | null>(null);
    useEffect(() => () => lookup.current?.abort(), [orgId]);

    const show = async (id: string, byCandidate = false, positionId?: string | null, silentMissing = false) => {
        lookup.current?.abort();
        const ctrl = new AbortController();
        lookup.current = ctrl;
        const res = await api<{ record: CandidateRecord }>(`/api/candidates/${encodeURIComponent(id)}${qs({ orgId, by: byCandidate ? 'candidate' : undefined })}`, { signal: ctrl.signal });
        if (ctrl.signal.aborted) return false;
        if (!res.ok) { if (!silentMissing || res.status !== 404) notify(res.error, 'error'); if (res.noAccess) reportError(res); return false; }
        if (res.data.record.deletedAt) {
            if (!silentMissing) notify('This candidate record is archived.', 'info');
            return false;
        }
        setProfile({ record: res.data.record, positionId: positionId ?? undefined });
        return true;
    };

    const record = profile?.record;
    return {
        show,
        drawer: record && (
            <>
                <CandidateDetails key={record.id} record={record} open={!editing} onClose={() => setProfile(null)} onEdit={() => setEditing(true)}
                    orgId={orgId} onChanged={onChanged} preferredPositionId={profile.positionId} />
                {editing && <RecordForm orgId={orgId} record={record} open onClose={() => setEditing(false)} onSaved={saved => {
                    setProfile(current => current && { ...current, record: saved });
                    setEditing(false);
                    onChanged?.();
                }} />}
            </>
        ),
    };
}
