import test from 'node:test';
import assert from 'node:assert/strict';
import { loadTs } from './load-ts.mjs';
const { NO_EXPENSE_FILTERS, expenseFilterOptions, filterExpenses } = loadTs('frontend/lib/pettyCash/expenseFilters.ts');
const row = (id, vendor, amount, more = {}) => ({ id, vendor, amount, description: '', category: 'Miscellaneous', payment_mode: 'Cash', review_status: 'pending', documents: [], ...more });
const rows = [
    row('a', 'Ms Goodluck Florist', 2000, { bill_pending: true, description: 'Advance for VFS Events' }),
    row('b', 'ms goodluck florist ', 3000, { bill_pending: true, description: 'Balance for VFS Events' }),
    row('c', 'Hitesh Waghela', 200, { category: 'Travel', payment_mode: 'UPI', payment_ref: '162981746100', documents: [{ id: 'd' }], review_status: 'accepted' }),
    row('e', 'Ravi HK', 20),
];
const ids = filters => filterExpenses(rows, { ...NO_EXPENSE_FILTERS, ...filters }).map(r => r.id).join('');
test('no filter keeps every expense', () => assert.equal(ids({}), 'abce'));
test('payees that differ only by case or spaces are one option with a count', () => {
    const { payees } = expenseFilterOptions(rows);
    assert.equal(payees.length, 3);
    const florist = payees.find(p => p.value === 'ms goodluck florist');
    assert.equal(florist.count, 2);
    assert.equal(ids({ payee: florist.value }), 'ab');
});
test('bill filter separates attached, pending and no bill', () => {
    assert.equal(ids({ bill: 'attached' }), 'c');
    assert.equal(ids({ bill: 'pending' }), 'ab');
    assert.equal(ids({ bill: 'none' }), 'e');
});
test('search matches name, purpose, amount with a comma, and UTR; filters combine', () => {
    assert.equal(ids({ search: 'vfs balance' }), 'b');
    assert.equal(ids({ search: '2,000' }), 'a');
    assert.equal(ids({ search: '1629817' }), 'c');
    assert.equal(ids({ category: 'Travel', status: 'accepted' }), 'c');
    assert.equal(ids({ category: 'Travel', bill: 'pending' }), '');
});
