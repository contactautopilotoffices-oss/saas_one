import test from 'node:test';
import assert from 'node:assert/strict';
import { BUILTIN_STEPS, buildClaimSteps, chooseFlow, claimSteps, decide, homeProperty, isApproverOnClaim, isMyTurn, storableSteps } from '../../backend/lib/reimbursements/approvalRules';

const NOW = '2026-12-09T10:00:00.000Z';
const flowSteps = [
    { id: 'a', name: 'Manager', type: 'manager' as const, user_ids: [] },
    { id: 'b', name: 'Accounts', type: 'people' as const, user_ids: ['acc-1', 'acc-2'] },
];

test('a property with its own steps uses them, others use the default, none falls back to the manager', () => {
    const rows = [
        { property_id: null, steps: [flowSteps[1]], payer_ids: ['pay-default'] },
        { property_id: 'prop-a', steps: flowSteps, payer_ids: ['pay-a'] },
    ];
    assert.deepEqual(chooseFlow(rows, 'prop-a'), { propertyId: 'prop-a', source: 'property', steps: flowSteps, payerIds: ['pay-a'] });
    assert.equal(chooseFlow(rows, 'prop-b').source, 'default');
    assert.deepEqual(chooseFlow(rows, 'prop-b').payerIds, ['pay-default']);
    assert.equal(chooseFlow(rows, null).source, 'default');
    assert.deepEqual(chooseFlow([], 'prop-a'), { propertyId: 'prop-a', source: 'builtin', steps: BUILTIN_STEPS, payerIds: [] });
});

test('home property is the single property membership, otherwise none', () => {
    assert.equal(homeProperty(['p1']), 'p1');
    assert.equal(homeProperty(['p1', 'p1']), 'p1');
    assert.equal(homeProperty(['p1', 'p2']), null);
    assert.equal(homeProperty([]), null);
});

test('building steps resolves the manager, drops the requester and starts at step one', () => {
    const built = buildClaimSteps(flowSteps, 'acc-1', 'mgr');
    assert.ok('steps' in built);
    assert.deepEqual(built.steps.map(step => [step.approver_ids, step.status]), [[['mgr'], 'pending'], [['acc-2'], 'waiting']]);
});

test('a step with nobody but the requester cannot be submitted', () => {
    assert.ok('error' in buildClaimSteps(flowSteps, 'emp', null));
    const onlyMe = [{ id: 'x', name: 'Finance', type: 'people' as const, user_ids: ['emp'] }];
    const result = buildClaimSteps(onlyMe, 'emp', null);
    assert.ok('error' in result && result.error.includes('Finance'));
});

test('approving walks through each step, then the claim is approved', () => {
    const built = buildClaimSteps(flowSteps, 'emp', 'mgr');
    assert.ok('steps' in built);
    assert.equal(decide(built.steps, 0, 'acc-1', 'approve', NOW).ok, false, 'not their step yet');
    const first = decide(built.steps, 0, 'mgr', 'approve', NOW);
    assert.ok(first.ok);
    assert.equal(first.status, 'submitted');
    assert.equal(first.currentStep, 1);
    assert.equal(first.steps[0].acted_by, 'mgr');
    assert.equal(first.steps[1].status, 'pending');
    const second = decide(first.steps, 1, 'acc-2', 'approve', NOW);
    assert.ok(second.ok);
    assert.equal(second.status, 'approved');
    assert.equal(second.currentStep, 1);
    assert.equal(decide(second.steps, 1, 'acc-1', 'approve', NOW).ok, false, 'a decided step cannot be decided again');
});

test('a rejection stops the claim at that step with the reason', () => {
    const built = buildClaimSteps(flowSteps, 'emp', 'mgr');
    assert.ok('steps' in built);
    const result = decide(built.steps, 0, 'mgr', 'reject', NOW, 'Missing bills');
    assert.ok(result.ok);
    assert.equal(result.status, 'rejected');
    assert.equal(result.steps[0].remarks, 'Missing bills');
    assert.equal(result.steps[1].status, 'waiting');
});

test('claims submitted before flows existed act as one manager step', () => {
    const legacy = { approval_steps: [], manager_id: 'mgr', status: 'submitted', current_step: 0 };
    assert.deepEqual(claimSteps(legacy).map(step => step.approver_ids), [['mgr']]);
    assert.equal(isMyTurn(legacy, 'mgr'), true);
    assert.equal(isMyTurn(legacy, 'other'), false);
    assert.equal(isApproverOnClaim({ ...legacy, status: 'paid' }, 'mgr'), true);
    assert.deepEqual(claimSteps({ approval_steps: [], manager_id: null, status: 'draft' }), []);
    const decided = decide(claimSteps(legacy), 0, 'mgr', 'approve', NOW);
    assert.ok(decided.ok && decided.status === 'approved');
});

test('stored steps drop display-only names', () => {
    const [stored] = storableSteps([{ name: 'M', type: 'manager', approver_ids: ['m'], status: 'pending', approvers: [{ id: 'm', full_name: 'Mona' }], acted_by_name: 'Mona' }]);
    assert.deepEqual(Object.keys(stored).sort(), ['acted_at', 'acted_by', 'approver_ids', 'name', 'remarks', 'status', 'type']);
});
