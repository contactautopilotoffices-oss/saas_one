import test from 'node:test';
import assert from 'node:assert/strict';

import {
    isValidationTicketExpired,
    closeExpiredPendingValidationTickets,
} from '../backend/lib/ticketing/autoCloseValidation.ts';

function createMockSupabase(initialTickets) {
    const tickets = initialTickets.map(t => ({ ...t }));
    const activityLogs = [];

    const admin = {
        activityLogs,
        tickets,
        from(table) {
            if (table === 'tickets') {
                let filters = {};
                let rangeBounds = null;
                let updatePayload = null;
                let inIds = null;
                let cutoff = null;

                const query = {
                    select() { return query; },
                    update(payload) {
                        updatePayload = payload;
                        return query;
                    },
                    eq(col, val) {
                        filters[col] = val;
                        return query;
                    },
                    in(col, vals) {
                        if (col === 'id') inIds = new Set(vals);
                        return query;
                    },
                    order(col) {
                        assert.equal(col, 'id');
                        return query;
                    },
                    or(filter) {
                        const match = /^resolved_at\.lt\.(.+),and\(resolved_at\.is\.null,updated_at\.lt\.\1\)$/.exec(filter);
                        assert.ok(match);
                        cutoff = match[1];
                        return query;
                    },
                    range(from, to) {
                        rangeBounds = [from, to];
                        return query;
                    },
                    then(resolve, reject) {
                        if (updatePayload) {
                            admin.beforeUpdate?.();
                            assert.ok(cutoff);
                            const updated = [];
                            for (const row of tickets) {
                                const matchesStatus = !filters.status || row.status === filters.status;
                                const matchesId = !inIds || inIds.has(row.id);
                                const stillExpired = Date.parse(row.resolved_at ?? row.updated_at) < Date.parse(cutoff);
                                if (matchesStatus && matchesId && stillExpired) {
                                    Object.assign(row, updatePayload);
                                    updated.push({ id: row.id });
                                }
                            }
                            return Promise.resolve({ data: updated, error: null }).then(resolve, reject);
                        }

                        let rows = tickets.filter(r =>
                            Object.entries(filters).every(([k, v]) => r[k] === v)
                        );
                        if (rangeBounds) {
                            rows = rows.slice(rangeBounds[0], rangeBounds[1] + 1);
                        }
                        return Promise.resolve({ data: rows, error: null }).then(resolve, reject);
                    },
                };
                return query;
            }

            if (table === 'ticket_activity_log') {
                return {
                    insert(rows) {
                        activityLogs.push(...rows);
                        return Promise.resolve({ data: rows, error: null });
                    },
                };
            }

            throw new Error(`Unexpected table: ${table}`);
        },
    };

    return admin;
}

test('isValidationTicketExpired uses resolved_at with updated_at fallback', () => {
    const cutoffIso = '2026-10-13T00:00:00.000Z';

    assert.equal(
        isValidationTicketExpired({ resolved_at: '2026-10-12T23:59:59.000Z', updated_at: '2026-11-01T00:00:00.000Z' }, cutoffIso),
        true
    );
    assert.equal(
        isValidationTicketExpired({ resolved_at: '2026-10-13T00:00:00.000Z', updated_at: '2026-09-01T00:00:00.000Z' }, cutoffIso),
        false
    );
    assert.equal(
        isValidationTicketExpired({ resolved_at: null, updated_at: '2026-10-01T00:00:00.000Z' }, cutoffIso),
        true
    );
    assert.equal(
        isValidationTicketExpired({ resolved_at: null, updated_at: null }, cutoffIso),
        false
    );
});

test('closeExpiredPendingValidationTickets supports dryRun and closes only >30 day pending_validation tickets', async () => {
    const now = new Date('2026-11-12T10:00:00.000Z');
    const mock = createMockSupabase([
        { id: 't1', ticket_number: 'T-1', title: 'Old resolved', property_id: 'p1', organization_id: 'o1', status: 'pending_validation', validation_status: 'pending', resolved_at: '2026-10-01T00:00:00.000Z', updated_at: '2026-10-01T00:00:00.000Z', created_at: '2026-09-25T00:00:00.000Z' },
        { id: 't2', ticket_number: 'T-2', title: 'Old null resolved_at', property_id: 'p1', organization_id: 'o1', status: 'pending_validation', validation_status: 'pending', resolved_at: null, updated_at: '2026-10-10T00:00:00.000Z', created_at: '2026-09-25T00:00:00.000Z' },
        { id: 't3', ticket_number: 'T-3', title: 'Recent pending', property_id: 'p1', organization_id: 'o1', status: 'pending_validation', validation_status: 'pending', resolved_at: '2026-11-01T00:00:00.000Z', updated_at: '2026-11-01T00:00:00.000Z', created_at: '2026-09-01T00:00:00.000Z' },
        { id: 't4', ticket_number: 'T-4', title: 'Old open ticket', property_id: 'p1', organization_id: 'o1', status: 'open', validation_status: null, resolved_at: null, updated_at: '2026-09-01T00:00:00.000Z', created_at: '2026-09-01T00:00:00.000Z' },
    ]);

    const dryResult = await closeExpiredPendingValidationTickets(mock, { dryRun: true, now });
    assert.equal(dryResult.checkedCount, 3);
    assert.equal(dryResult.eligibleCount, 2);
    assert.equal(dryResult.closedCount, 0);
    assert.equal(mock.tickets.find(t => t.id === 't1').status, 'pending_validation');
    assert.equal(mock.activityLogs.length, 0);

    const execResult = await closeExpiredPendingValidationTickets(mock, { now });
    assert.equal(execResult.checkedCount, 3);
    assert.equal(execResult.eligibleCount, 2);
    assert.equal(execResult.closedCount, 2);
    assert.deepEqual(execResult.errors, []);

    assert.equal(mock.tickets.find(t => t.id === 't1').status, 'closed');
    assert.equal(mock.tickets.find(t => t.id === 't2').status, 'closed');
    assert.equal(mock.tickets.find(t => t.id === 't3').status, 'pending_validation');
    assert.equal(mock.tickets.find(t => t.id === 't4').status, 'open');

    assert.equal(mock.activityLogs.length, 2);
    assert.deepEqual(mock.activityLogs.map(l => ({
        ticket_id: l.ticket_id,
        user_id: l.user_id,
        action: l.action,
        old_value: l.old_value,
        new_value: l.new_value,
    })), [
        { ticket_id: 't1', user_id: null, action: 'auto_closed_validation_timeout', old_value: 'pending_validation', new_value: 'closed' },
        { ticket_id: 't2', user_id: null, action: 'auto_closed_validation_timeout', old_value: 'pending_validation', new_value: 'closed' },
    ]);
});

test('a ticket that enters pending validation again before the update stays pending', async () => {
    const now = new Date('2026-11-12T10:00:00.000Z');
    const mock = createMockSupabase([{ id: 't1', status: 'pending_validation', resolved_at: '2026-10-01T00:00:00.000Z' }]);
    mock.beforeUpdate = () => { mock.tickets[0].resolved_at = now.toISOString(); };

    const result = await closeExpiredPendingValidationTickets(mock, { now });
    assert.equal(result.eligibleCount, 1);
    assert.equal(result.closedCount, 0);
    assert.equal(mock.tickets[0].status, 'pending_validation');
    assert.equal(mock.activityLogs.length, 0);
});
