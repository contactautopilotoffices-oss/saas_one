'use client';

import { SkeletonList } from '@/frontend/components/ui/Skeleton';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/frontend/components/ui/button';
import { Input, inputClassName } from '@/frontend/components/ui/input';
import { pcJson } from '@/frontend/components/pettyCash/workflowTypes';
import type { ClaimScope, VisibilityPerson, VisibilityRule } from '@/frontend/lib/reimbursements/visibility';
import styles from './reimbursements.module.css';

type Data = { roles: string[]; people: VisibilityPerson[]; rules: VisibilityRule[]; available: boolean };
const endpoint = '/api/reimbursements/visibility';
const scopeLabels: Record<ClaimScope, string> = {
    all: 'All submitted employee claims',
    assigned: 'Own and assigned claims only',
};

async function load<T>(url: string, init?: RequestInit): Promise<T> {
    const response = await fetch(url, init);
    const body = await response.json().catch(() => null);
    if (!response.ok) throw new Error(body?.error || 'Could not access claim visibility.');
    return body;
}

export default function ReimbursementClaimVisibility({ orgId, onSaved }: { orgId: string; onSaved: () => void }) {
    const [data, setData] = useState<Data | null>(null);
    const [error, setError] = useState('');
    const [message, setMessage] = useState('');
    const [busy, setBusy] = useState(false);
    const [query, setQuery] = useState('');
    const [kind, setKind] = useState<VisibilityRule['subject_type']>('role');
    const [subject, setSubject] = useState('');
    const [scope, setScope] = useState<ClaimScope | ''>('');
    const scopeSelect = useRef<HTMLSelectElement>(null);

    useEffect(() => {
        const controller = new AbortController();
        void load<Data>(`${endpoint}?org_id=${encodeURIComponent(orgId)}`, { signal: controller.signal, cache: 'no-store' })
            .then(setData).catch(err => { if (!controller.signal.aborted) setError(err.message); });
        return () => controller.abort();
    }, [orgId]);

    const saved = data?.rules.find(rule => rule.subject_type === kind && rule.subject === subject)?.scope ?? '';
    const employeeNames = new Map(data?.people.map(person => [person.id, person.full_name]));
    const options = kind === 'role'
        ? (data?.roles ?? []).map(role => ({ id: role, name: role.replaceAll('_', ' ') }))
        : (data?.people ?? []).filter(person => person.id === subject || `${person.full_name} ${person.email ?? ''} ${person.roles.join(' ')}`.toLowerCase().includes(query.trim().toLowerCase()))
            .map(person => ({ id: person.id, name: person.email ? `${person.full_name} (${person.email})` : person.full_name }));

    async function save(ruleToSave: VisibilityRule) {
        setBusy(true);
        setError('');
        setMessage('');
        try {
            const { rule } = await load<{ rule: VisibilityRule }>(endpoint, pcJson({ organization_id: orgId, ...ruleToSave }, 'PUT'));
            setData(current => current && ({ ...current, rules: [
                ...current.rules.filter(item => item.subject_type !== rule.subject_type || item.subject !== rule.subject),
                ...(rule.scope ? [rule] : []),
            ] }));
            if (rule.scope === null && kind === rule.subject_type && subject === rule.subject) setScope('');
            setMessage(rule.scope === null ? 'Rule deleted.' : 'Claim visibility saved.');
            onSaved();
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Could not save claim visibility.');
        } finally {
            setBusy(false);
        }
    }

    return <section aria-label="Claim visibility settings" className={`${styles.panel} max-w-3xl space-y-4 p-5`}>
        <div>
            <h2 className="text-base font-semibold text-text-primary">Claim visibility</h2>
            <p className="mt-1 text-sm text-text-secondary">Employee overrides take precedence. If role rules disagree, the more restrictive rule applies. Drafts are visible to their submitters.</p>
        </div>
        {error && <p role="alert" className="text-sm text-error">{error}</p>}
        {message && <p role="status" className="text-sm text-text-primary">{message}</p>}
        {!data && !error && <SkeletonList rows={3} columns={3} label="Loading visibility settings…" />}
        {data && <>
            {!data.available && <p role="status" className="rounded-lg border border-border bg-surface-elevated p-3 text-sm text-text-secondary">Apply the claim visibility migration to save rules.</p>}
            <form className="space-y-3" onSubmit={event => { event.preventDefault(); if (subject && saved !== scope && data.available) void save({ subject_type: kind, subject, scope: scope || null }); }}>
                <fieldset disabled={busy} className="grid gap-4 sm:grid-cols-2">
                    <label className="grid gap-1 text-sm text-text-primary">Manage by
                        <select className={inputClassName} value={kind} onChange={event => {
                            setKind(event.target.value === 'employee' ? 'employee' : 'role'); setSubject(''); setScope(''); setMessage(''); setError('');
                        }}>
                            <option value="role">Role</option><option value="employee">Employee</option>
                        </select>
                    </label>
                    {kind === 'employee' && <label className="grid gap-1 text-sm text-text-primary">Find an employee
                        <Input value={query} onChange={event => setQuery(event.target.value)} placeholder="Name, email or role" />
                    </label>}
                    <label className="grid gap-1 text-sm text-text-primary">{kind === 'role' ? 'Role' : 'Employee'}
                        <select className={inputClassName} value={subject} onChange={event => {
                            const id = event.target.value;
                            setSubject(id);
                            setScope(data.rules.find(rule => rule.subject_type === kind && rule.subject === id)?.scope ?? '');
                            setMessage(''); setError('');
                        }}>
                            <option value="">{options.length ? 'Select…' : 'No matches'}</option>
                            {options.map(option => <option key={option.id} value={option.id}>{option.name}</option>)}
                        </select>
                    </label>
                    <label className="grid gap-1 text-sm text-text-primary">Can view
                        <select ref={scopeSelect} className={inputClassName} value={scope} disabled={!subject} onChange={event => setScope(event.target.value as ClaimScope | '')}>
                            <option value="">{kind === 'employee' ? 'Use role rules' : 'Use default'}</option>
                            <option value="all">{scopeLabels.all}</option>
                            <option value="assigned">{scopeLabels.assigned}</option>
                        </select>
                    </label>
                </fieldset>
                <Button type="submit" disabled={!data.available || !subject || saved === scope || busy}>{busy ? 'Saving…' : 'Save visibility'}</Button>
            </form>
            {data.available && <div className="space-y-2 border-t border-border pt-4">
                <h3 className="text-sm font-semibold text-text-primary">Saved rules</h3>
                {data.rules.length ? <div className="overflow-x-auto">
                    <table aria-label="Saved visibility rules" className="w-full text-left text-sm">
                        <thead className="text-text-secondary">
                            <tr>
                                <th scope="col" className="py-2 pr-4 font-medium">Type</th>
                                <th scope="col" className="py-2 pr-4 font-medium">Role or employee</th>
                                <th scope="col" className="py-2 font-medium">Can view</th>
                                <th scope="col" className="py-2 text-right font-medium">Actions</th>
                            </tr>
                        </thead>
                        <tbody className="text-text-primary">
                            {data.rules.map(rule => rule.scope && <tr key={`${rule.subject_type}:${rule.subject}`} className="border-t border-border">
                                <td className="py-3 pr-4">{rule.subject_type === 'role' ? 'Role' : 'Employee'}</td>
                                <th scope="row" className="py-3 pr-4 font-medium">{rule.subject_type === 'role' ? rule.subject.replaceAll('_', ' ') : employeeNames.get(rule.subject) ?? rule.subject}</th>
                                <td className="py-3">{scopeLabels[rule.scope]}</td>
                                <td className="whitespace-nowrap py-3 text-right">
                                    <button type="button" disabled={busy} className="mr-3 font-medium text-primary hover:underline disabled:opacity-50" onClick={() => {
                                        setKind(rule.subject_type); setSubject(rule.subject); setScope(rule.scope ?? ''); setError(''); setMessage('');
                                        requestAnimationFrame(() => scopeSelect.current?.focus());
                                    }}>Edit</button>
                                    <button type="button" disabled={busy} className="font-medium text-error hover:underline disabled:opacity-50" onClick={() => {
                                        if (window.confirm('Delete this claim visibility rule?')) void save({ ...rule, scope: null });
                                    }}>Delete</button>
                                </td>
                            </tr>)}
                        </tbody>
                    </table>
                </div> : <p className="text-sm text-text-secondary">No custom rules saved. Default claim visibility applies.</p>}
            </div>}
        </>}
    </section>;
}
