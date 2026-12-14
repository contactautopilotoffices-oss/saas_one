import test from 'node:test';
import assert from 'node:assert/strict';
import { isTestCrmLead } from '../backend/lib/crm/testLead';

test('does not match substrings like Latest or Contest in campaign names', () => {
    assert.equal(isTestCrmLead({ campaign: 'Managed Office - Lower Parel (Latest)' }), false);
    assert.equal(isTestCrmLead({ campaign: 'Q4 Contest Campaign' }), false);
    assert.equal(isTestCrmLead({ campaign: 'Greatest Workspace Offer' }), false);
});

test('matches actual test/testing/sandbox campaigns and sandbox leads', () => {
    assert.equal(isTestCrmLead({ campaign: 'Test Campaign' }), true);
    assert.equal(isTestCrmLead({ campaign: 'meta_test_lead' }), true);
    assert.equal(isTestCrmLead({ campaign: 'QA-Testing-01' }), true);
    assert.equal(isTestCrmLead({ campaign: 'sandbox' }), true);
    assert.equal(isTestCrmLead({ company_name: 'My Test Sandbox Corp' }), true);
    assert.equal(isTestCrmLead({ email: 'test@autopilotoffices.com' }), true);
    assert.equal(isTestCrmLead({ contact_number: '+917028232515' }), true);
});
