import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture, request } from './fixtures.mjs';
import { loadTs } from '../petty-cash/load-ts.mjs';

// A property_admin whose plain 'staff' org row HR reactivated for recruitment (the Sher Singh case).
const withPlainOrgRow = (f, orgRole = 'staff') => {
    f.db.users.push({ id: 'admin', full_name: 'Property Admin' });
    f.db.organization_memberships.push({ user_id: 'admin', organization_id: 'o1', role: orgRole, is_active: true, approval_status: 'approved' });
    f.db.property_memberships.push(
        { user_id: 'admin', property_id: 'p1', organization_id: 'o1', role: 'property_admin', is_active: true, approval_status: 'approved' },
        { user_id: 'admin', property_id: 'p2', organization_id: 'o1', role: 'property_admin', is_active: true, approval_status: 'approved' });
};
const updateRole = (f, body) => f.route('update-role').POST(request({ userId: 'admin', organizationId: 'o1', ...body }));
const orgRow = f => f.db.organization_memberships.find(m => m.user_id === 'admin');

test('setting a property role does not switch off the plain staff org row', async () => {
    const f = fixture(); withPlainOrgRow(f);
    assert.equal((await updateRole(f, { newRole: 'property_admin', propertyId: 'p1' })).status, 200);
    assert.equal(orgRow(f).is_active, true);
    assert.equal(orgRow(f).role, 'staff');
    assert.ok(f.db.property_memberships.filter(m => m.user_id === 'admin').every(m => m.role === 'property_admin' && m.is_active));
    assert.ok(!f.writes.some(w => w.table === 'organization_memberships'));
    const [log] = f.db.user_management_audit_logs;
    assert.equal(log.details.oldRole, 'property_admin');
    assert.equal(log.details.oldRoleSource, 'property');
});

test('a real org-wide role moved to a property role is still a demotion', async () => {
    const f = fixture(); withPlainOrgRow(f, 'procurement');
    assert.equal((await updateRole(f, { newRole: 'property_admin', propertyId: 'p1' })).status, 200);
    assert.equal(orgRow(f).is_active, false);
    assert.equal(f.db.user_management_audit_logs[0].details.oldRoleSource, 'org');
});

test('User Management shows the property role over a plain staff org row', () => {
    const { effectiveUserRole } = loadTs('backend/lib/users/managementRoles.ts', {});
    assert.equal(effectiveUserRole('staff', 'property_admin'), 'property_admin');
    assert.equal(effectiveUserRole('staff', null), 'staff');
    assert.equal(effectiveUserRole('hr', 'property_admin'), 'hr');
    assert.equal(effectiveUserRole(null, 'mst'), 'mst');
    assert.equal(effectiveUserRole(null, null), null);
});
