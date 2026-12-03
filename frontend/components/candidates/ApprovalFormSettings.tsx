'use client';

import { useEffect, useState } from 'react';
import { ArrowDown, ArrowUp } from 'lucide-react';
import { APPROVAL_FORM_LABELS, DEFAULT_APPROVAL_FORM, type ApprovalFormField } from '@/backend/lib/candidates/candidate-approval-types';
import { CTC_INPUT_LABELS, CTC_REQUIRED_FIELDS, DEFAULT_CTC_FORM, type CtcField } from '@/backend/lib/candidates/ctc-calculator';
import { api, qs } from './api';
import { BTN_GHOST, BTN_PRIMARY, CARD, INPUT, useUi } from './ui';

const PATH = '/api/candidates/approval-form';

type FormField = ApprovalFormField | CtcField;

export default function ApprovalFormSettings({ orgId, kind = 'approval' }: { orgId: string; kind?: 'approval' | 'ctc' }) {
    const ctc = kind === 'ctc';
    const title = ctc ? 'CTC calculator' : 'Candidate approval form';
    const defaults = ctc ? DEFAULT_CTC_FORM : DEFAULT_APPROVAL_FORM;
    const names: Record<string, string> = ctc ? CTC_INPUT_LABELS : APPROVAL_FORM_LABELS;
    const { notify } = useUi();
    const [fields, setFields] = useState<FormField[]>([]);
    const [saved, setSaved] = useState<FormField[]>([]);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    useEffect(() => {
        const ctrl = new AbortController();
        void api<{ fields: FormField[] }>(`${PATH}${qs({ orgId, kind })}`, { signal: ctrl.signal }).then(res => {
            if (ctrl.signal.aborted) return;
            if (!res.ok) { setError(res.error); return; }
            setFields(res.data.fields); setSaved(res.data.fields); setError('');
        });
        return () => ctrl.abort();
    }, [orgId, kind]);

    const change = (key: FormField['key'], patch: Partial<Omit<FormField, 'key'>>) =>
        setFields(rows => rows.map(row => row.key === key ? { ...row, ...patch } : row));
    const move = (index: number, offset: number) => setFields(rows => {
        const next = [...rows];
        [next[index], next[index + offset]] = [next[index + offset], next[index]];
        return next;
    });
    const dirty = JSON.stringify(fields) !== JSON.stringify(saved);
    async function save() {
        setBusy(true); setError('');
        const res = await api<{ fields: FormField[] }>(PATH, { method: 'PUT', json: { orgId, kind, fields } });
        setBusy(false);
        if (!res.ok) { setError(res.error); return; }
        setSaved(res.data.fields); setFields(res.data.fields);
        notify(`${title} settings saved.`, 'success');
    }

    return <section aria-label={`${title} fields`} className={`${CARD} space-y-4 p-4`}>
        {!fields.length && !error && <p role="status">Loading fields…</p>}
        {!!fields.length && <>
            <p className="text-sm text-text-secondary">{ctc ? 'Rename and reorder calculator inputs or hide optional settings. The calculation modes require the locked inputs.' : 'These settings apply to new approval requests. Candidate name, profile and joining CTC still need values for the hiring workflow.'}</p>
            <fieldset disabled={busy}>
                <legend className="sr-only">{title} fields</legend>
                <ol className="divide-y divide-border">
                    {fields.map((field, index) => {
                        const name = names[field.key];
                        const locked = ctc && CTC_REQUIRED_FIELDS.some(key => key === field.key);
                        return <li key={field.key} className="flex flex-wrap items-center gap-3 py-2.5">
                            <label className="min-w-[14rem] flex-1"><span className="block text-xs text-text-secondary">{name}</span>
                                <input aria-label={`Label for ${name}`} className={INPUT} maxLength={80} value={field.label} onChange={e => change(field.key, { label: e.target.value })} />
                            </label>
                            <label className="text-sm"><input type="checkbox" aria-label={`Show ${name}`} disabled={locked} checked={field.visible} onChange={e => change(field.key, { visible: e.target.checked })} /> Show</label>
                            <label className="text-sm"><input type="checkbox" aria-label={`Require ${name}`} checked={field.required} disabled={locked || !field.visible} onChange={e => change(field.key, { required: e.target.checked })} /> Required</label>
                            <div className="flex gap-1">
                                <button className={BTN_GHOST} type="button" disabled={index === 0} onClick={() => move(index, -1)} aria-label={`Move ${name} up`}><ArrowUp size={16} /></button>
                                <button className={BTN_GHOST} type="button" disabled={index === fields.length - 1} onClick={() => move(index, 1)} aria-label={`Move ${name} down`}><ArrowDown size={16} /></button>
                            </div>
                        </li>;
                    })}
                </ol>
                <div className="mt-3 flex flex-wrap justify-end gap-2">
                    <button className={BTN_GHOST} type="button" onClick={() => setFields(defaults)}>Restore defaults</button>
                    <button className={BTN_PRIMARY} type="button" disabled={!dirty || !fields.some(field => field.visible) || fields.some(field => !field.label.trim())}
                        onClick={() => void save()}>{busy ? 'Saving…' : 'Save form'}</button>
                </div>
            </fieldset>
        </>}
        {error && <p role="alert" className="text-sm text-error">{error}</p>}
    </section>;
}
