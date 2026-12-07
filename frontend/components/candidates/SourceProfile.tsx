'use client';

import { useEffect, useState } from 'react';
import { api, qs } from './api';
import { BTN_SECONDARY, CARD } from './ui';

interface Data {
    conflicts: { id: string; field: string; value: unknown; current: unknown }[];
    resumes: { id: string; url: string; state: string; error: string | null; file_id: string | null }[];
}

const fieldLabel = (key: string) => key.replace(/^custom:/, '').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/_/g, ' ').replace(/^./, c => c.toUpperCase());
const display = (value: unknown) => Array.isArray(value) ? value.join(', ') : value == null ? 'Empty' : typeof value === 'object' ? JSON.stringify(value) : String(value);

export default function SourceProfile({ orgId, id, section }: { orgId: string; id: string; section: 'profile' | 'resume' }) {
    const [data, setData] = useState<Data | null>(null);
    const [error, setError] = useState('');
    const [nonce, setNonce] = useState(0);
    const [busy, setBusy] = useState(false);
    const path = `/api/candidates/${encodeURIComponent(id)}/enrichment`;
    useEffect(() => {
        const controller = new AbortController();
        void api<Data>(`${path}${qs({ orgId })}`, { signal: controller.signal }).then(result => {
            if (controller.signal.aborted) return;
            if (result.ok) {
                setData(result.data);
                setError('');
            } else setError(result.error);
        });
        return () => controller.abort();
    }, [path, orgId, nonce]);

    const act = async (input: Record<string, unknown>) => {
        setBusy(true);
        const result = await api(path, { json: { orgId, ...input } });
        setBusy(false);
        if (result.ok) setNonce(n => n + 1);
        else setError(result.error);
    };
    const connect = async () => {
        const tab = window.open('', '_blank');
        if (!tab) { setError('Allow pop-ups to connect Google Drive.'); return; }
        tab.opener = null;
        setBusy(true);
        const result = await api<{ url: string }>('/api/candidates/providers', { json: { orgId, provider: 'google_drive', action: 'connect' } });
        setBusy(false);
        if (result.ok) tab.location.href = result.data.url;
        else { tab.close(); setError(result.error); }
    };

    const conflicts = data?.conflicts.filter(c => !c.field.startsWith('custom:')) ?? [];
    const resumes = data?.resumes ?? [];
    if (!error && (section === 'profile' ? !conflicts.length : !resumes.length)) return null;

    return (
        <section className={`${CARD} space-y-3 px-4 py-3 text-sm`}>
            {error && <p role="alert" className="text-error">{error}</p>}
            {section === 'profile' && !!conflicts.length && (
                <details>
                    <summary className="cursor-pointer font-semibold">Candidate details to review</summary>
                    <ul className="mt-2 space-y-3">
                        {conflicts.map(item => <li key={item.id} className="space-y-1 border-t border-border pt-2">
                            <p className="font-medium">{fieldLabel(item.field)}</p>
                            <p className="break-words">Current value · {display(item.current)}</p>
                            <p className="break-words">Proposed value · {display(item.value)}</p>
                            <div className="flex flex-wrap gap-2">
                                <button type="button" disabled={busy} className={BTN_SECONDARY} onClick={() => void act({ id: item.id, expected: item.current, accept: true })}>Use proposed value</button>
                                <button type="button" disabled={busy} className={BTN_SECONDARY} onClick={() => void act({ id: item.id, expected: item.current, accept: false })}>Keep current value</button>
                            </div>
                        </li>)}
                    </ul>
                </details>
            )}
            {section === 'resume' && !!resumes.length && (
                <details>
                    <summary className="cursor-pointer font-semibold">Linked resume imports</summary>
                    <button type="button" className={`${BTN_SECONDARY} my-2`} disabled={busy} onClick={() => void connect()}>Connect Google Drive</button>
                    <ul className="space-y-2">
                        {resumes.map(resume => <li key={resume.id} className="space-y-1">
                            <a href={resume.url} target="_blank" rel="noopener noreferrer" className="text-primary underline">Original resume</a><span> · {resume.state}</span>
                            {resume.error && <p className="text-error">{resume.error}</p>}
                            {resume.file_id && <a className="block text-primary underline" href={`/api/candidates/resumes/${encodeURIComponent(resume.file_id)}${qs({ orgId, inline: '1' })}`} target="_blank" rel="noopener noreferrer">Open stored resume</a>}
                            {resume.state === 'failed' && <button type="button" disabled={busy} className={BTN_SECONDARY} onClick={() => void act({ action: 'retry-resume', id: resume.id })}>Retry import</button>}
                        </li>)}
                    </ul>
                </details>
            )}
        </section>
    );
}
