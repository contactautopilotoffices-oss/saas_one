import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isSamePersonName } from '../../backend/lib/hr/linkedAccountName';

test('a profile linked to someone else\'s account does not count as the same person', () => {
    // E291: Afzal Khan's profile was linked to Akshay's account, and an edit renamed Akshay to "Afzal Khan".
    assert.equal(isSamePersonName('Akshay', 'Afzal Khan', 'Afzal Khan'), false);
    assert.equal(isSamePersonName('Partha Nayek', 'Arun Kumar'), false);
    assert.equal(isSamePersonName('RL Shivaraj', 'Sana Saleha'), false);
});

test('the real owner still syncs, including spelling variants and renames', () => {
    assert.equal(isSamePersonName('Afzal Khan', 'Afzal Khan'), true);
    assert.equal(isSamePersonName('Siddalingappa ', 'Siddhalingappa Nagond'), true);
    assert.equal(isSamePersonName('Shriharii', 'Shrihari Gardas'), true);
    assert.equal(isSamePersonName('Rushab shah', 'Rushabh Shah'), true);
    // Fixing a profile name: the account matches the old name, so the new name may be copied over.
    assert.equal(isSamePersonName('Afzal Khan', 'Afzal Khan', 'Afzal Ahmed Khan'), true);
});

test('an account with no name has nothing to protect', () => {
    assert.equal(isSamePersonName(null, 'Meghna Aneed'), true);
    assert.equal(isSamePersonName('  ', 'Meghna Aneed'), true);
});
