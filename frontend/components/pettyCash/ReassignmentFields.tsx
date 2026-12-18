'use client';
import { useEffect, useState } from 'react';
import { departmentRouteFor, pcFetch, type Context, type DepartmentRoute } from './workflowTypes';
interface Assignment { property_id: string; user_id: string; kind: string; is_primary: boolean; user?: { full_name?: string; email?: string } }
/** The request's department people first (so they are preselected), then the property's, without repeats. */
function routedPeople(assignments: Assignment[], departments: Context['departments'], departmentRoutes: DepartmentRoute[], department: string, propertyId: string): Assignment[] {
    const chosen = departmentRouteFor({ departments, department_routes: departmentRoutes }, department, propertyId);
    const rows: Assignment[] = [
        ...(chosen ? [
            { property_id: propertyId, kind: 'allocator', user_id: chosen.allocator_id, is_primary: true, user: chosen.allocator || undefined },
            { property_id: propertyId, kind: 'approver', user_id: chosen.approver_id, is_primary: true, user: chosen.approver || undefined },
        ] : []),
        ...assignments.filter(row => row.property_id === propertyId && row.is_primary),
    ];
    return rows.filter((row, index) => rows.findIndex(other => other.kind === row.kind && other.user_id === row.user_id) === index);
}
export default function ReassignmentFields({ org, propertyId, requesterId, department = '', departments }: { org: string; propertyId: string; requesterId: string; department?: string; departments?: Context['departments'] }) {
    const [rows, setRows] = useState<Assignment[]>([]); const [error, setError] = useState(''); const [loading, setLoading] = useState(true);
    useEffect(() => {
        let active = true;
        pcFetch<{ assignments: Assignment[]; department_assignments?: DepartmentRoute[] }>(`/api/petty-cash/assignments?org_id=${org}`).then(data => { if (active) setRows(routedPeople(data.assignments, departments, data.department_assignments || [], department, propertyId).filter(row => row.user_id !== requesterId)); }).catch(e => { if (active) setError(e.message); }).finally(() => { if (active) setLoading(false); });
        return () => { active = false; };
    }, [org, propertyId, requesterId, department, departments]);
    if (loading) return <p>Loading configured actors…<input type="text" required value="" readOnly className="sr-only" aria-label="Routing still loading" /></p>;
    return <fieldset className="space-y-3"><legend>Assign the configured allocator and approver</legend><p>This restarts allocation and preserves earlier decisions in the timeline.</p>{error && <p role="alert">{error}</p>}{['allocator', 'approver'].map(kind => <label className="block" key={kind}>{kind === 'allocator' ? 'Assigned allocator' : 'Assigned approver'}<select aria-label={kind === 'allocator' ? 'Assigned allocator' : 'Assigned approver'} className="pc-input" name={`reassign_${kind}_id`} required defaultValue={rows.find(row => row.kind === kind && row.is_primary)?.user_id || ''}><option value="">Select configured {kind}</option>{rows.filter(row => row.kind === kind).map(row => <option key={row.user_id} value={row.user_id}>{row.user?.full_name || row.user?.email || row.user_id}</option>)}</select></label>)}</fieldset>;
}
