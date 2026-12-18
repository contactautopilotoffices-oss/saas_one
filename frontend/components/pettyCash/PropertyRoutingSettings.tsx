'use client';
import { useEffect, useRef, useState } from 'react';
import { Building2, CheckCircle2, Loader2, Save, ShieldCheck, UserRound } from 'lucide-react';
import { Button } from '@/frontend/components/ui/button';
import SearchableSelect from './SearchableSelect';
import { pcCached, pcFetch, pcJson, pcLoad, type Context, type DepartmentRoute } from './workflowTypes';
interface Candidate { id: string; full_name: string; email: string; roles?: string[]; property_association?: string }
interface Assignment { property_id: string; kind: string; user_id: string; is_primary: boolean; property?: { name: string; petty_cash_proof_threshold?: number } }
interface RoutingConfig { assignments: Assignment[]; department_assignments?: DepartmentRoute[] }
export default function PropertyRoutingSettings({ context, revision, onSaved }: { context: Context; revision?: number; onSaved: () => void }) {
    // Off until sql/petty_cash_department_routing.sql has been run: then only property routing, with two different people, can be saved.
    const departmentsOn = context.department_routing_ready !== false;
    const departments = departmentsOn ? context.departments || [] : [];
    // Empty department = the property's own routing. Empty property (departments only) = all properties.
    const [department, setDepartment] = useState('');
    const [property, setProperty] = useState(context.configuration_properties[0]?.id || '');
    const [departmentRows, setDepartmentRows] = useState<DepartmentRoute[]>([]);
    const [users, setUsers] = useState<Candidate[]>([]);
    const [allocator, setAllocator] = useState(''); const [approver, setApprover] = useState('');
    const [proofThreshold, setProofThreshold] = useState('500');
    const [allowBillPending, setAllowBillPending] = useState(false);
    const [error, setError] = useState(''); const [message, setMessage] = useState('');
    const [busy, setBusy] = useState(false); const [loading, setLoading] = useState(true); const [retry, setRetry] = useState(0);
    // Saving reloads the context; reading it here keeps that reload from clearing the form or its saved message.
    const configured = useRef(context.configuration_properties);
    useEffect(() => { configured.current = context.configuration_properties; }, [context.configuration_properties]);
    useEffect(() => {
        let active = true; setUsers([]); setAllocator(''); setApprover(''); setMessage(''); setError('');
        if (!property && !department) { setLoading(false); return; }
        const initialThreshold = configured.current.find(p => p.id === property)?.petty_cash_proof_threshold;
        if (initialThreshold !== undefined) setProofThreshold(String(initialThreshold));
        setAllowBillPending(!!configured.current.find(p => p.id === property)?.petty_cash_allow_bill_pending);
        // Kept for the visit, so re-opening this tab shows the routing at once (cleared after a save or Refresh).
        const candidatesUrl = `/api/petty-cash/candidates?org_id=${context.organization_id}${property ? `&property_id=${property}` : '&scope=organization'}`;
        const assignmentsUrl = `/api/petty-cash/assignments?org_id=${context.organization_id}`;
        const show = (candidates: { users: Candidate[] }, config: RoutingConfig) => {
            setUsers(candidates.users);
            setDepartmentRows(config.department_assignments || []);
            if (department) {
                const row = (config.department_assignments || []).find(item => item.department_id === department && (item.property_id || '') === property);
                setAllocator(row?.allocator_id || ''); setApprover(row?.approver_id || '');
                return;
            }
            const rows = config.assignments.filter(row => row.property_id === property && row.is_primary);
            setAllocator(rows.find(row => row.kind === 'allocator')?.user_id || '');
            setApprover(rows.find(row => row.kind === 'approver')?.user_id || '');
            const threshold = rows[0]?.property?.petty_cash_proof_threshold;
            if (threshold !== undefined) setProofThreshold(String(threshold));
        };
        const cachedCandidates = pcCached<{ users: Candidate[] }>(candidatesUrl);
        const cachedAssignments = pcCached<RoutingConfig>(assignmentsUrl);
        if (cachedCandidates && cachedAssignments) { show(cachedCandidates, cachedAssignments); setLoading(false); return; }
        setLoading(true);
        Promise.all([
            pcLoad<{ users: Candidate[] }>(candidatesUrl),
            pcLoad<RoutingConfig>(assignmentsUrl),
        ]).then(([candidates, config]) => { if (active) show(candidates, config); }).catch(reason => { if (active) setError(reason instanceof Error ? reason.message : 'Could not load routing'); })
            .finally(() => { if (active) setLoading(false); });
        return () => { active = false; };
    }, [department, property, context.organization_id, revision, retry]);
    const options = users.map(user => ({ value: user.id, label: user.full_name || user.email, description: user.email || undefined, searchText: `${user.roles?.join(' ') || ''} ${user.property_association || ''}` }));
    const unavailable = (!loading && allocator && !users.some(user => user.id === allocator)) || (!loading && approver && !users.some(user => user.id === approver));
    const samePerson = !!allocator && allocator === approver;
    const ready = !loading && !error && !busy && (property || department) && allocator && approver && !unavailable && (departmentsOn || !samePerson);
    const departmentName = departments.find(item => item.id === department)?.name || '';
    const propertyName = (id: string | null) => id ? context.configuration_properties.find(item => item.id === id)?.name || 'Unavailable property' : 'All properties';
    const saved = departmentRows.find(row => row.department_id === department && (row.property_id || '') === property);
    const inherits = !!property && departmentRows.some(row => row.department_id === department && !row.property_id) ? `${departmentName} for all properties` : 'the property routing';
    const listed = departmentRows.map(row => ({ ...row, name: departments.find(item => item.id === row.department_id)?.name || 'Inactive department' }))
        .sort((a, b) => a.name.localeCompare(b.name) || propertyName(a.property_id).localeCompare(propertyName(b.property_id)));
    const chooseDepartment = (value: string) => {
        setDepartment(value);
        if (value && !department) setProperty('');
        if (!value && !property) setProperty(context.configuration_properties[0]?.id || '');
    };
    // Requests of the department still waiting for allocation follow a routing change (pc_reroute_pending).
    const movedNote = (moved?: number) => moved ? ` ${moved} request${moved === 1 ? '' : 's'} waiting for allocation moved to the new people.` : '';
    const remove = async (row: DepartmentRoute, name: string) => {
        if (!window.confirm(`Remove the ${name} routing for ${propertyName(row.property_id)}? New requests will use the next routing that applies.`)) return;
        setBusy(true); setMessage(''); setError('');
        try {
            const removed = await pcFetch<{ routing?: { moved?: number } }>('/api/petty-cash/assignments', pcJson({ organization_id: context.organization_id, department_id: row.department_id, property_id: row.property_id }, 'DELETE'));
            setDepartmentRows(rows => rows.filter(item => item.department_id !== row.department_id || item.property_id !== row.property_id));
            if (row.department_id === department && (row.property_id || '') === property) { setAllocator(''); setApprover(''); }
            setMessage(`${name} routing removed for ${propertyName(row.property_id)}.${movedNote(removed.routing?.moved)}`); onSaved();
        } catch (reason) { setError(reason instanceof Error ? reason.message : 'Remove failed'); } finally { setBusy(false); }
    };
    return <form className="pc-panel rounded-3xl bg-white dark:bg-[#161b22] border border-slate-100 dark:border-[#30363d] shadow-sm overflow-hidden" onSubmit={async event => {
        event.preventDefault(); if (!ready) return; setBusy(true); setMessage(''); setError('');
        try {
            const result = await pcFetch<{ routing?: { moved?: number } }>('/api/petty-cash/assignments', pcJson({
                organization_id: context.organization_id,
                ...(department ? { department_id: department } : {}),
                property_id: property || null,
                allocator_id: allocator,
                approver_id: approver,
                allocator_backups: [],
                approver_backups: [],
                proof_threshold: Number(proofThreshold) >= 0 ? Number(proofThreshold) : 500,
                ...(department ? {} : { allow_bill_pending: allowBillPending })
            }, 'PUT'));
            if (department) {
                const person = (userId: string) => { const user = users.find(item => item.id === userId); return user ? { id: user.id, full_name: user.full_name, email: user.email } : null; };
                setDepartmentRows(rows => [...rows.filter(row => row.department_id !== department || (row.property_id || '') !== property),
                    { department_id: department, property_id: property || null, allocator_id: allocator, approver_id: approver, allocator: person(allocator), approver: person(approver) }]);
            } else {
                // Re-opening this property before the context reload finishes must show the value just saved.
                configured.current = configured.current.map(item => item.id === property ? { ...item, petty_cash_allow_bill_pending: allowBillPending } : item);
            }
            setMessage(department ? `${departmentName} routing saved for ${propertyName(property || null)}. New requests will use it.${movedNote(result.routing?.moved)}` : 'Routing and bill rules saved. New requests and expenses will use these rules.'); onSaved();
        } catch (reason) { setError(reason instanceof Error ? reason.message : 'Save failed'); } finally { setBusy(false); }
    }}>
        <div className="pc-panel-heading p-6 border-b border-slate-100 dark:border-[#30363d] flex items-center gap-3.5"><div className="pc-icon-tile w-11 h-11 rounded-2xl bg-primary/10 border border-primary/20 flex items-center justify-center text-primary shrink-0"><Building2 size={20} /></div><div><h2 className="text-xl font-black text-slate-900 dark:text-white tracking-tight">Department & Property Routing</h2><p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">Set the allocator and approver for a department, then for the properties under it. A department without its own setup uses the property routing.</p></div></div>
        {!context.configuration_properties.length ? <div className="pc-empty p-12 text-center"><Building2 size={28} className="text-slate-400 mb-2" /><h3>No properties available</h3><p>Add a property to configure its petty cash routing.</p></div> : <>
            <div className="pc-routing-body space-y-5 p-6">
                <div className="grid md:grid-cols-2 gap-4">
                    <div>
                        <SearchableSelect label="Department" value={department} options={[{ value: '', label: 'No department (property routing)' }, ...departments.map(item => ({ value: item.id, label: item.name }))]} onChange={chooseDepartment} disabled={busy || !departmentsOn} />
                    </div>
                    <div>
                        <SearchableSelect label="Property" value={property} options={[...(department ? [{ value: '', label: 'All properties' }] : []), ...context.configuration_properties.map(item => ({ value: item.id, label: item.name }))]} onChange={setProperty} disabled={busy} />
                    </div>
                    {!department && <div>
                        <label className="block text-xs font-bold text-slate-700 dark:text-slate-300">
                            Proof Required Limit (₹)
                            <input
                                type="number"
                                min="0"
                                step="1"
                                className="pc-input mt-1.5"
                                value={proofThreshold}
                                onChange={e => setProofThreshold(e.target.value)}
                                placeholder="500"
                                disabled={busy || loading}
                                required
                            />
                        </label>
                        <p className="pc-help text-[11px] text-slate-500 dark:text-slate-400 mt-1">Expenses exceeding this amount require bills/receipts. Expenses up to this amount only require purpose.</p>
                    </div>}
                </div>
                {!department && <label className="flex items-start gap-2.5 p-3 rounded-xl border border-slate-200 dark:border-[#30363d] text-xs cursor-pointer">
                    <input
                        type="checkbox"
                        className="mt-0.5"
                        checked={allowBillPending}
                        onChange={e => setAllowBillPending(e.target.checked)}
                        disabled={busy || loading}
                    />
                    <span>
                        <span className="font-bold text-slate-900 dark:text-white">Allow adding the bill later</span>
                        <span className="block text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">Ticked: staff can save an expense without a bill (tagged Bill pending) and upload it later. Accounts can accept it only after the bill is added. Not ticked: the normal rule, bills over the limit must be uploaded when saving.</span>
                    </span>
                </label>}
                <div className="grid md:grid-cols-2 gap-4">
                    <div className="pc-routing-stage"><div className="flex items-center gap-2 text-primary mb-3"><UserRound size={18} /><span className="text-xs font-semibold uppercase tracking-wider">1 · Allocation</span></div><SearchableSelect label="Allocator" value={allocator} options={options} onChange={value => { setAllocator(value); if (!departmentsOn && value === approver) setApprover(''); }} disabled={busy || loading || !!error} emptyMessage="No eligible users match your search." /><p className="pc-help">Reviews the request and decides the cash amount.</p></div>
                    <div className="pc-routing-stage"><div className="flex items-center gap-2 text-primary mb-3"><ShieldCheck size={18} /><span className="text-xs font-semibold uppercase tracking-wider">2 · Approval</span></div><SearchableSelect label="Approver" value={approver} options={departmentsOn ? options : options.filter(option => option.value !== allocator)} onChange={setApprover} disabled={busy || loading || !!error} emptyMessage="No eligible users match your search." /><p className="pc-help">Approves the allocation before Accounts makes payment.</p></div>
                </div>
                {!departmentsOn && <p role="status" className="pc-notice"><span>Department routing is not switched on for this database yet. Run <code>sql/petty_cash_department_routing.sql</code> in the Supabase SQL editor, then press Refresh. Until then you can set property routing here, with two different people.</span></p>}
                {samePerson && departmentsOn && <p role="status" className="pc-notice">Same person for both: they get one &quot;Allocate &amp; Approve&quot; step, then the request goes straight to Accounts for payment.</p>}
                {department && !loading && !error && !saved && <p className="pc-help">{departmentName} has no setup for {propertyName(property || null)} yet. Until you save one, its requests use {inherits}.</p>}
                {loading && <p role="status" className="flex items-center gap-2 text-sm text-text-secondary"><Loader2 size={16} className="animate-spin" />Loading routing…</p>}
                {!loading && !error && !users.length && <p className="pc-notice">No eligible internal users are available here. Check their active property or organization memberships.</p>}
                {unavailable && <p role="alert" className="pc-notice">A configured user is no longer eligible. Select an active allocator and approver before saving.</p>}
                {error && <div role="alert" className="pc-alert flex flex-wrap items-center justify-between gap-3"><span>{error}</span><Button type="button" variant="solid" size="sm" onClick={() => setRetry(value => value + 1)}>Retry</Button></div>}
                {message && <p role="status" className="pc-success"><CheckCircle2 size={18} className="shrink-0" />{message}</p>}
                {!!listed.length && <div className="pc-table-wrap">
                    <table className="pc-list-table w-full min-w-[640px]">
                        <thead><tr><th>Department</th><th>Property</th><th>Allocator</th><th>Approver</th><th className="!text-right">Actions</th></tr></thead>
                        <tbody>{listed.map(row => <tr key={`${row.department_id}:${row.property_id || 'all'}`}>
                            <td className="font-medium">{row.name}</td>
                            <td>{propertyName(row.property_id)}</td>
                            {row.allocator_id === row.approver_id
                                ? <td colSpan={2}>{row.allocator?.full_name || row.allocator?.email || '—'}<span className="pc-l2">Allocates &amp; approves</span></td>
                                : <><td>{row.allocator?.full_name || row.allocator?.email || '—'}</td><td>{row.approver?.full_name || row.approver?.email || '—'}</td></>}
                            <td className="whitespace-nowrap text-right">
                                <button type="button" className="pc-tlink" disabled={busy} aria-label={`Edit ${row.name} routing for ${propertyName(row.property_id)}`} onClick={() => { setDepartment(row.department_id); setProperty(row.property_id || ''); }}>Edit</button>
                                <button type="button" className="pc-tlink pc-bad ml-2" disabled={busy} aria-label={`Remove ${row.name} routing for ${propertyName(row.property_id)}`} onClick={() => { void remove(row, row.name); }}>Remove</button>
                            </td>
                        </tr>)}</tbody>
                    </table>
                </div>}
            </div>
            <div className="pc-panel-footer"><p className="text-xs text-text-secondary max-w-lg">{departmentsOn ? 'Choose the same person twice for one-step approval. ' : ''}Changes apply to new requests and to requests still waiting for allocation. Requests already allocated keep their people.</p><Button disabled={!ready} className="gap-2 shrink-0" type="submit">{busy ? <Loader2 size={16} className="animate-spin" /> : <Save size={16} />}{busy ? 'Saving…' : 'Save routing'}</Button></div>
        </>}
    </form>;
}
