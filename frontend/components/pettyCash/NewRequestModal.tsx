'use client';

import { useState } from 'react';
import WorkflowModal from './WorkflowModal';
import ProofUpload from './ProofUpload';
import { departmentNames, departmentRouteFor, pcFetch, pcJson, type Department, type DepartmentRoute, type Property, type Route, type Upload } from './workflowTypes';

export default function NewRequestModal({
    open,
    properties,
    organizationId,
    routes = [],
    departments = [],
    departmentRoutes = [],
    defaultDepartment,
    canSubmit = true,
    blocker,
    onClose,
    onCreated
}: {
    open: boolean;
    properties: Property[];
    organizationId?: string;
    routes?: Route[];
    departments?: Department[];
    departmentRoutes?: DepartmentRoute[];
    /** The requester's own department from HR; pre-selected, and they can still pick another. */
    defaultDepartment?: string | null;
    canSubmit?: boolean;
    blocker?: string | null;
    onClose: () => void;
    onCreated: () => void;
}) {
    const [property, setProperty] = useState(properties.length === 1 ? properties[0].id : '');
    const [department, setDepartment] = useState(defaultDepartment && departments.some(d => d.name === defaultDepartment) ? defaultDepartment : '');
    const [proofs, setProofs] = useState<Upload[]>([]);
    const [uploading, setUploading] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');

    if (!open) return null;

    // The department's own people first; otherwise the property's.
    const departmentRoute = departmentRouteFor({ departments, department_routes: departmentRoutes }, department, property);
    const propertyActors = routes.filter(r => r.property_id === property);
    const allocator = departmentRoute ? departmentRoute.allocator : propertyActors.find(r => r.kind === 'allocator')?.user;
    const approver = departmentRoute ? departmentRoute.approver : propertyActors.find(r => r.kind === 'approver')?.user;
    const configured = !!allocator && !!approver;
    const actors = configured && allocator.id === approver.id
        ? [{ role: 'Allocates & approves', user: allocator }]
        : [{ role: 'Allocator', user: allocator }, { role: 'Approver', user: approver }].filter(a => a.user);

    return (
        <WorkflowModal title="Request Petty Cash" onClose={onClose} busy={busy || uploading} maxWidth="max-w-2xl">
            <form
                className="space-y-4"
                onSubmit={async event => {
                    event.preventDefault();
                    setBusy(true);
                    setError('');
                    const form = new FormData(event.currentTarget);
                    const saveDraft = ((event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement)?.value === 'draft';

                    try {
                        await pcFetch(
                            '/api/petty-cash',
                            pcJson({
                                organization_id: organizationId,
                                property_id: property,
                                amount_requested: form.get('amount'),
                                purpose: form.get('purpose'),
                                department,
                                category: 'Multi-purpose',
                                payment_mode: 'Cash',
                                documents: proofs,
                                save_draft: saveDraft
                            })
                        );
                        onCreated();
                    } catch (e) {
                        setError(e instanceof Error ? e.message : 'Request failed');
                    } finally {
                        setBusy(false);
                    }
                }}
            >
                <label className="block">
                    Department
                    <select
                        aria-label="Department"
                        required
                        className="pc-input"
                        name="department"
                        value={department}
                        onChange={e => setDepartment(e.target.value)}
                    >
                        <option value="">Select department</option>
                        {departmentNames(departments).map(name => (
                            <option key={name} value={name}>
                                {name}
                            </option>
                        ))}
                    </select>
                </label>
                {properties.length === 1 ? (
                    <p>
                        Property: <strong>{properties[0].name}</strong>
                    </p>
                ) : (
                    <label className="block">
                        Property
                        <select
                            aria-label="Property"
                            required
                            className="pc-input"
                            value={property}
                            onChange={e => setProperty(e.target.value)}
                        >
                            <option value="">Select assigned property</option>
                            {properties.map(p => (
                                <option key={p.id} value={p.id}>
                                    {p.name}
                                </option>
                            ))}
                        </select>
                    </label>
                )}
                {!properties.length && <p role="alert">An active property assignment is needed to request cash.</p>}
                {property && department && (
                    <div className="rounded-[10px] border border-[#D5E6E7] bg-[rgba(47,111,115,0.06)] dark:border-[#30363d] dark:bg-transparent px-4 py-3 grid gap-3 sm:grid-cols-2">
                        {actors.map(r => (
                            <p key={r.role} className="text-sm">
                                <span className="block text-xs text-text-secondary">{r.role}</span>
                                <strong className="font-semibold">{r.user?.full_name || r.user?.email}</strong>
                            </p>
                        ))}
                        {!configured && <p role="alert" className="sm:col-span-2 text-sm">Ask an org or ops super admin to configure routing for this department or property.</p>}
                    </div>
                )}
                <label className="block">
                    Amount (₹)
                    <input className="pc-input" name="amount" type="number" min="0.01" step="0.01" required />
                </label>
                <label className="block">
                    Purpose
                    <textarea className="pc-input" name="purpose" required maxLength={2000} />
                </label>

                {/* Supporting Documents Section with Explicit Optional Clarity */}
                <div className="space-y-2">
                    <div className="flex items-center justify-between">
                        <span className="text-[13px] font-semibold text-slate-800 dark:text-slate-200">
                            Supporting Quotation / Estimate <span className="font-normal text-slate-400">(Optional)</span>
                        </span>
                        <span className="text-[10px] font-bold text-emerald-600 dark:text-emerald-400 bg-emerald-500/10 px-2.5 py-0.5 rounded-full border border-emerald-500/20">
                            No bills needed now
                        </span>
                    </div>
                    <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                        Receipts and bills are <strong>not required</strong> when requesting cash. You will submit spend receipts during settlement after cash is used. You may optionally attach a vendor quotation or estimate here if available.
                    </p>
                    <ProofUpload
                        org={organizationId || ''}
                        value={proofs}
                        onChange={setProofs}
                        disabled={busy}
                        onBusyChange={setUploading}
                        label="Attach Quotation / Estimate (Optional)"
                    />
                </div>

                {error && <p role="alert" className="pc-alert">{error}</p>}
                {blocker && <p role="status" className="pc-notice">Submission unavailable: {blocker}. You can save a draft.</p>}
                {/* Submit stays first in the DOM so Enter submits; row-reverse puts it on the right. */}
                <div className="flex flex-row-reverse flex-wrap justify-start gap-3 border-t border-border pt-4">
                    <button
                        className="pc-button"
                        disabled={busy || uploading || !property || !department || !configured || !canSubmit}
                    >
                        {busy ? 'Saving…' : 'Submit request'}
                    </button>
                    <button
                        className="pc-button pc-button-secondary"
                        type="submit"
                        value="draft"
                        disabled={busy || uploading || !property}
                    >
                        Save draft
                    </button>
                </div>
            </form>
        </WorkflowModal>
    );
}
