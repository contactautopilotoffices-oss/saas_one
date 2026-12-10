import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatActualAppRole } from '../../frontend/lib/accounts/roles';

test('the directory shows the real app role, not one guessed from the designation', () => {
    // E291 Afzal Khan: staff in the app, BMS Operator by designation.
    assert.equal(formatActualAppRole({ actual_app_role: 'staff', app_role: 'bms_operator', designation: 'BMS Operator' }), 'Staff / App User');
    // A Sr Manager whose account is a property admin shows the account role.
    assert.equal(formatActualAppRole({ actual_app_role: 'property_admin', app_role: 'property_admin', designation: 'Sr Manager' }), 'Property Admin');
    assert.equal(formatActualAppRole({ actual_app_role: 'mst', designation: 'Office Boy' }), 'MST / Technician');
});

test('a linked account with no membership says so', () => {
    assert.equal(formatActualAppRole({ actual_app_role: null, designation: 'Architect' }), 'No app role');
});

test('rows from an older response without actual_app_role keep the old label', () => {
    assert.equal(formatActualAppRole({ app_role: 'property_admin', designation: 'Architect' }), 'Property Admin');
});
