import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pendingStepFor } from '../../frontend/components/candidates/pending-step';

test('a refused pipeline move names the pending step and where it is done', () => {
  assert.deepEqual(pendingStepFor('Mark screening complete in Calls before moving this candidate forward.')?.go, { kind: 'tab', tab: 'calls', label: 'Open Calls' });
  assert.equal(pendingStepFor('Mark the L1 interview Done and collect its scorecards before continuing.')?.go.kind, 'tab');
  assert.deepEqual(pendingStepFor('Complete the preceding interview rounds and collect their scorecards before continuing.')?.go, { kind: 'tab', tab: 'interviews', label: 'Open Interviews' });
  const activity = pendingStepFor('Complete Technical round before advancing (pass all activities).');
  assert.equal(activity?.title, 'Technical round is not complete yet');
  assert.equal(activity?.go.kind, 'activities');
  assert.deepEqual(pendingStepFor('The candidate must accept the LOI before moving to Offer Letter.')?.go, { kind: 'tab', tab: 'approval', label: 'Open Approval & Offer' });
  assert.equal(pendingStepFor('Approval Granted updates when a reviewer approves the request from Approval & Offer.', 'approval_granted')?.title, 'Approval step pending');
});

test('refusals that are not a pending step stay plain errors', () => {
  assert.equal(pendingStepFor("The candidate's stage changed. Refresh and try again."), null);
  assert.equal(pendingStepFor('Complete the previous step before moving to Joined.', 'joined'), null);
  assert.equal(pendingStepFor(''), null);
});
