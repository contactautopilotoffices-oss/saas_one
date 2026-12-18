'use client';

import { SkeletonList } from '@/frontend/components/ui/Skeleton';
import { useEffect, useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, Banknote, Building2, CheckCircle2, Info, Layers, Loader2, Plus, Save, Search, Trash2, UserRound, Users, X } from 'lucide-react';
import { cn } from '@/backend/lib/utils';
import { Button } from '@/frontend/components/ui/button';
import { Input } from '@/frontend/components/ui/input';
import { pcJson } from '@/frontend/components/pettyCash/workflowTypes';
import { flowSchema, type Flow, type FlowStep, type PropertyOption } from '@/frontend/lib/reimbursements/monthly';

type PersonOption = { id: string; full_name: string; email?: string | null; roles: string[] };
const endpoint = '/api/reimbursements/flows';
const DEFAULT = 'default';
const newStep = (name: string, type: FlowStep['type'] = 'people'): FlowStep => ({ id: crypto.randomUUID(), name, type, user_ids: [] });
const STARTER: FlowStep[] = [newStep('Reporting manager', 'manager'), newStep('Accounts')];

async function api<T>(url: string, init?: RequestInit): Promise<T> {
    const response = await fetch(url, init);
    const data = await response.json().catch(() => null);
    if (!response.ok) throw new Error(data?.error || 'Could not update the approval setup.');
    return data;
}

function PeoplePicker({ people, value, onChange, placeholder }: { people: PersonOption[]; value: string[]; onChange: (ids: string[]) => void; placeholder: string }) {
    const [query, setQuery] = useState('');
    const [open, setOpen] = useState(false);
    const chosen = value.map(id => people.find(person => person.id === id) ?? { id, full_name: 'Unavailable user', roles: [] });
    const matches = people.filter(person => !value.includes(person.id) &&
        `${person.full_name} ${person.email ?? ''} ${person.roles.join(' ')}`.toLowerCase().includes(query.trim().toLowerCase())).slice(0, 30);
    return <div className="space-y-2">
        {chosen.length > 0 && <div className="flex flex-wrap gap-1.5">
            {chosen.map(person => <span key={person.id} className="inline-flex items-center gap-1 rounded-full border border-primary/30 bg-primary/10 py-0.5 pl-2.5 pr-1 text-xs font-medium text-primary">
                {person.full_name}
                <button type="button" aria-label={`Remove ${person.full_name}`} className="grid size-5 place-items-center rounded-full hover:bg-primary/20" onClick={() => onChange(value.filter(id => id !== person.id))}><X className="size-3" /></button>
            </span>)}
        </div>}
        <div className="relative">
            <Search aria-hidden className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-text-secondary" />
            <Input value={query} placeholder={placeholder} className="pl-8" onFocus={() => setOpen(true)} onBlur={() => window.setTimeout(() => setOpen(false), 150)} onChange={event => { setQuery(event.target.value); setOpen(true); }} />
            {open && <ul role="listbox" className="absolute z-20 mt-1 max-h-60 w-full overflow-y-auto rounded-[var(--radius-md)] border border-border bg-surface p-1 shadow-lg">
                {matches.length === 0 && <li className="px-3 py-2 text-xs text-text-secondary">No matching people.</li>}
                {matches.map(person => <li key={person.id}>
                    <button type="button" className="flex w-full flex-col rounded-[var(--radius-sm)] px-3 py-1.5 text-left hover:bg-surface-elevated" onMouseDown={event => event.preventDefault()} onClick={() => { onChange([...value, person.id]); setQuery(''); }}>
                        <span className="text-sm font-medium text-text-primary">{person.full_name}</span>
                        <span className="text-[11px] capitalize text-text-secondary">{[person.roles.join(', '), person.email].filter(Boolean).join(' · ')}</span>
                    </button>
                </li>)}
            </ul>}
        </div>
    </div>;
}

export default function ReimbursementApprovalSetup({ orgId }: { orgId: string }) {
    const [flows, setFlows] = useState<Flow[]>([]);
    const [properties, setProperties] = useState<PropertyOption[]>([]);
    const [people, setPeople] = useState<PersonOption[]>([]);
    const [scope, setScope] = useState(DEFAULT);
    const [steps, setSteps] = useState<FlowStep[]>([]);
    const [payers, setPayers] = useState<string[]>([]);
    const [dirty, setDirty] = useState(false);
    const [loading, setLoading] = useState(true);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [message, setMessage] = useState('');
    const [propertyQuery, setPropertyQuery] = useState('');

    useEffect(() => {
        let active = true;
        setLoading(true);
        api<{ flows: Flow[]; properties: PropertyOption[]; people: PersonOption[] }>(`${endpoint}?org_id=${encodeURIComponent(orgId)}`, { cache: 'no-store' })
            .then(data => { if (active) { setFlows(data.flows); setProperties(data.properties); setPeople(data.people); } })
            .catch(err => { if (active) setError(err.message); })
            .finally(() => { if (active) setLoading(false); });
        return () => { active = false; };
    }, [orgId]);

    const defaultFlow = flows.find(flow => flow.property_id === null);
    const ownFlow = scope === DEFAULT ? defaultFlow : flows.find(flow => flow.property_id === scope);
    const propertyName = (id: string) => properties.find(property => property.id === id)?.name || 'Property';
    const scopeName = scope === DEFAULT ? 'Default (all properties)' : propertyName(scope);
    const editing = Boolean(ownFlow) || dirty;

    useEffect(() => {
        const source = scope === DEFAULT ? flows.find(flow => flow.property_id === null) : flows.find(flow => flow.property_id === scope);
        setSteps(source ? source.steps.map(step => ({ ...step })) : scope === DEFAULT ? STARTER.map(step => ({ ...step, id: crypto.randomUUID() })) : []);
        setPayers(source?.payer_ids ?? []);
        setDirty(scope === DEFAULT && !source);
    }, [scope, flows]);

    const filteredProperties = useMemo(() => properties.filter(property => property.name.toLowerCase().includes(propertyQuery.trim().toLowerCase())), [properties, propertyQuery]);

    function choose(next: string) {
        if (next === scope) return;
        if (dirty && (ownFlow || scope !== DEFAULT) && !window.confirm('Discard unsaved changes to these steps?')) return;
        setError(''); setMessage(''); setScope(next);
    }
    const edit = (change: (current: FlowStep[]) => FlowStep[]) => { setSteps(change); setDirty(true); setMessage(''); };
    const updateStep = (id: string, patch: Partial<FlowStep>) => edit(current => current.map(step => step.id === id ? { ...step, ...patch } : step));
    const move = (index: number, delta: number) => edit(current => {
        const next = [...current];
        const [item] = next.splice(index, 1);
        next.splice(index + delta, 0, item);
        return next;
    });

    async function run(action: () => Promise<void>) {
        setBusy(true); setError(''); setMessage('');
        try { await action(); } catch (err) { setError(err instanceof Error ? err.message : 'Could not save.'); } finally { setBusy(false); }
    }

    function save() {
        const body = { property_id: scope === DEFAULT ? null : scope, steps, payer_ids: payers };
        const parsed = flowSchema.safeParse(body);
        if (!parsed.success) { setError(parsed.error.issues[0]?.message || 'Check the steps.'); return; }
        void run(async () => {
            const data = await api<{ flow: Flow }>(endpoint, pcJson({ organization_id: orgId, ...parsed.data }, 'PUT'));
            setFlows(current => [...current.filter(flow => flow.property_id !== data.flow.property_id), data.flow]);
            setDirty(false);
            setMessage(`Saved. New claims for ${scopeName} will follow these steps. Claims already in review keep their old steps.`);
        });
    }

    function useDefault() {
        if (!window.confirm(`Remove ${scopeName}'s own steps? Its claims will follow the default steps.`)) return;
        void run(async () => {
            await api(`${endpoint}?${new URLSearchParams({ org_id: orgId, property_id: scope })}`, { method: 'DELETE' });
            setFlows(current => current.filter(flow => flow.property_id !== scope));
            setMessage(`${scopeName} now follows the default steps.`);
        });
    }

    if (loading) return <div role="status" className="rounded-[12px] border border-border bg-surface shadow-[0_1px_2px_rgb(16_24_40/4%)] overflow-hidden"><SkeletonList rows={4} columns={4} label="Loading approval setup…" /></div>;

    return <div className="space-y-4">
        <div className="rounded-[12px] border border-border bg-surface shadow-[0_1px_2px_rgb(16_24_40/4%)] p-4 sm:p-5">
            <div className="flex items-start gap-3">
                <span className="grid size-10 shrink-0 place-items-center rounded-[var(--radius-md)] bg-primary/10 text-primary"><Info className="size-5" /></span>
                <div className="space-y-1.5 text-sm">
                    <p className="font-bold text-text-primary">How reimbursement approval works</p>
                    <ol className="list-decimal space-y-1 pl-4 text-text-secondary">
                        <li>An employee submits a monthly claim. It goes through the <strong>steps in order</strong>, one after another.</li>
                        <li>On each step, <strong>any one</strong> of the people you add can approve or reject. A rejection stops the claim.</li>
                        <li>A <strong>Reporting manager</strong> step goes to the employee&apos;s manager from their HR profile (they can pick another before submitting).</li>
                        <li>After the last step, the <strong>payment people</strong> mark it paid. Leave them empty to let anyone with the Accounts role do it.</li>
                        <li>Claims use the steps of the employee&apos;s property. A property without its own steps uses the <strong>default</strong>.</li>
                    </ol>
                </div>
            </div>
        </div>

        {error && <div role="alert" className="rounded-[var(--radius-md)] border border-rose-200 bg-rose-50 px-4 py-2.5 text-sm text-rose-700 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-300">{error}</div>}
        {message && <div role="status" className="flex items-center gap-2 rounded-[var(--radius-md)] border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300"><CheckCircle2 className="size-4" />{message}</div>}

        <div className="grid gap-4 lg:grid-cols-[280px_minmax(0,1fr)]">
            <nav aria-label="Approval flows" className="rounded-[12px] border border-border bg-surface shadow-[0_1px_2px_rgb(16_24_40/4%)] h-fit space-y-2 p-3">
                <button type="button" onClick={() => choose(DEFAULT)} className={cn('flex w-full items-center gap-2.5 rounded-[var(--radius-md)] px-3 py-2.5 text-left', scope === DEFAULT ? 'bg-primary/10 text-primary' : 'hover:bg-surface-elevated')}>
                    <Layers className="size-4 shrink-0" />
                    <span className="min-w-0 flex-1"><span className="block text-sm font-semibold">Default steps</span><span className="block text-[11px] text-text-secondary">{defaultFlow ? `${defaultFlow.steps.length} step${defaultFlow.steps.length === 1 ? '' : 's'}` : 'Not set up yet'}</span></span>
                </button>
                <p className="px-1 pt-2 text-[11px] font-bold uppercase tracking-wide text-text-secondary">Properties</p>
                {properties.length > 6 && <Input value={propertyQuery} placeholder="Find a property" className="h-8" onChange={event => setPropertyQuery(event.target.value)} />}
                <div className="max-h-[420px] space-y-1 overflow-y-auto">
                    {filteredProperties.map(property => {
                        const own = flows.find(flow => flow.property_id === property.id);
                        return <button key={property.id} type="button" onClick={() => choose(property.id)} className={cn('flex w-full items-center gap-2.5 rounded-[var(--radius-md)] px-3 py-2 text-left', scope === property.id ? 'bg-primary/10 text-primary' : 'hover:bg-surface-elevated')}>
                            <Building2 className="size-4 shrink-0" />
                            <span className="min-w-0 flex-1 truncate text-sm font-medium">{property.name}</span>
                            <span className={cn('shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold', own ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300' : 'bg-surface-elevated text-text-secondary')}>{own ? 'Own steps' : 'Default'}</span>
                        </button>;
                    })}
                    {properties.length === 0 && <p className="px-3 py-2 text-xs text-text-secondary">No properties in this organization.</p>}
                </div>
            </nav>

            <fieldset disabled={busy} className="rounded-[12px] border border-border bg-surface shadow-[0_1px_2px_rgb(16_24_40/4%)] min-w-0 space-y-4 p-4 sm:p-5">
                <legend className="sr-only">Steps for {scopeName}</legend>
                <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                        <h2 className="text-lg font-bold text-text-primary">{scopeName}</h2>
                        <p className="text-sm text-text-secondary">{scope === DEFAULT
                            ? 'Used by every property that has no steps of its own, and by employees without a single home property.'
                            : `Used for claims by employees whose property is ${scopeName}.`}</p>
                    </div>
                    {dirty && <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-800 dark:bg-amber-950/50 dark:text-amber-300">Unsaved changes</span>}
                </div>

                {!editing ? <div className="space-y-3 rounded-[var(--radius-md)] border border-dashed border-border p-5 text-center">
                    <p className="text-sm text-text-secondary">{scopeName} uses the <strong>default steps</strong>{defaultFlow ? `: ${defaultFlow.steps.map(step => step.name).join(' → ')} → Payment` : ''}.</p>
                    <Button type="button" onClick={() => { setSteps((defaultFlow?.steps ?? STARTER).map(step => ({ ...step, id: crypto.randomUUID() }))); setPayers(defaultFlow?.payer_ids ?? []); setDirty(true); }}><Plus className="mr-1 size-4" /> Give this property its own steps</Button>
                </div> : <>
                    <ol className="space-y-3">
                        {steps.map((step, index) => <li key={step.id} className="rounded-[var(--radius-md)] border border-border bg-surface p-4">
                            <div className="flex flex-wrap items-center gap-2">
                                <span className="grid size-7 shrink-0 place-items-center rounded-full bg-primary text-xs font-bold text-white">{index + 1}</span>
                                <Input aria-label={`Step ${index + 1} name`} value={step.name} maxLength={60} placeholder="Step name, e.g. Accounts" className="h-9 max-w-xs flex-1 font-semibold" onChange={event => updateStep(step.id, { name: event.target.value })} />
                                <div className="ml-auto flex items-center gap-1">
                                    <Button type="button" size="sm" variant="ghost" className="px-2" aria-label="Move step up" disabled={index === 0} onClick={() => move(index, -1)}><ArrowUp className="size-4" /></Button>
                                    <Button type="button" size="sm" variant="ghost" className="px-2" aria-label="Move step down" disabled={index === steps.length - 1} onClick={() => move(index, 1)}><ArrowDown className="size-4" /></Button>
                                    <Button type="button" size="sm" variant="ghost" className="px-2 hover:text-rose-600" aria-label="Remove step" disabled={steps.length === 1} onClick={() => edit(current => current.filter(item => item.id !== step.id))}><Trash2 className="size-4" /></Button>
                                </div>
                            </div>
                            <div role="radiogroup" aria-label="Who approves this step" className="mt-3 grid gap-2 sm:grid-cols-2">
                                {([['manager', UserRound, 'Reporting manager', 'The employee’s own manager'], ['people', Users, 'Chosen people', 'Any one of the people you add']] as const).map(([type, Icon, title, hint]) =>
                                    <button key={type} type="button" role="radio" aria-checked={step.type === type} onClick={() => updateStep(step.id, { type })}
                                        className={cn('flex items-start gap-2.5 rounded-[var(--radius-md)] border p-3 text-left transition-colors', step.type === type ? 'border-primary bg-primary/5' : 'border-border hover:border-primary/40')}>
                                        <Icon className={cn('mt-0.5 size-4 shrink-0', step.type === type ? 'text-primary' : 'text-text-secondary')} />
                                        <span><span className="block text-sm font-semibold text-text-primary">{title}</span><span className="block text-xs text-text-secondary">{hint}</span></span>
                                    </button>)}
                            </div>
                            {step.type === 'people' && <div className="mt-3"><PeoplePicker people={people} value={step.user_ids} placeholder="Search people to add" onChange={user_ids => updateStep(step.id, { user_ids })} /></div>}
                        </li>)}
                    </ol>
                    <Button type="button" size="sm" variant="solid" disabled={steps.length >= 10} onClick={() => edit(current => [...current, newStep(`Step ${current.length + 1}`)])}><Plus className="mr-1 size-4" /> Add step</Button>

                    <div className="rounded-[var(--radius-md)] border border-border bg-surface p-4">
                        <p className="flex items-center gap-2 text-sm font-semibold text-text-primary"><Banknote className="size-4 text-primary" /> Payment: who marks claims paid</p>
                        <p className="mb-3 mt-0.5 text-xs text-text-secondary">After the last step approves, these people transfer the money and mark the claim paid. Leave empty to let anyone with the Accounts role do it.</p>
                        <PeoplePicker people={people} value={payers} placeholder="Search people for payment" onChange={ids => { setPayers(ids); setDirty(true); setMessage(''); }} />
                    </div>

                    <div className="rounded-[var(--radius-md)] bg-surface-elevated/60 px-4 py-3 text-sm">
                        <span className="font-semibold text-text-primary">Route: </span>
                        <span className="text-text-secondary">Employee submits → {steps.map(step => step.name || 'Unnamed step').join(' → ')} → Payment</span>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-4">
                        {scope !== DEFAULT && ownFlow ? <Button type="button" variant="solid" className="hover:text-rose-600" onClick={useDefault}>Use default steps instead</Button>
                            : scope !== DEFAULT ? <Button type="button" variant="solid" onClick={() => { setSteps([]); setDirty(false); }}>Cancel</Button> : <span />}
                        <Button type="button" disabled={!dirty} onClick={save}>{busy ? <Loader2 className="mr-1.5 size-4 animate-spin" /> : <Save className="mr-1.5 size-4" />} Save steps</Button>
                    </div>
                </>}
            </fieldset>
        </div>
    </div>;
}
