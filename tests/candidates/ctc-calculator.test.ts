import assert from 'node:assert/strict';
import test from 'node:test';
import { balancePersonalAllowance, calculateCtc, CTC_STATES, CTC_WAGES, ctcReviewIssue, ctcStateFor, ctcTotals, workbookProfessionalTax, type CtcInputs } from '../../backend/lib/candidates/ctc-calculator';

const [basicFloor, vda] = CTC_WAGES['Madhya Pradesh'].Skilled!;
const mp: CtcInputs = { state: 'Madhya Pradesh', basicFloor, vda, pf: true, esi: 'auto',
    maharashtraExemption: false, statutoryBonus: false, mediclaim: 408 };

test('reproduces the workbook’s MP gross, PF, medical insurance and annual CTC', () => {
    const lines = calculateCtc(579996, mp)!;
    assert.equal(lines['Basic pay'], 19650);
    assert.equal(lines['Variable dearness allowance'], 2850);
    assert.equal(lines['Employee PF'], 2700);
    assert.equal(lines['Employer PF'], 32400);
    assert.equal(lines['Medical insurance'], 4896);
    assert.equal(lines['Professional tax (monthly average)'], 208.33);
    assert.equal(ctcTotals(lines).gross, 45000);
    assert.equal(ctcTotals(lines).net, 42091.67);
    assert.equal(ctcTotals(lines).annual, 579996);
});

test('selects the specific work site, applies state slabs, and allows a manually verified wage floor', () => {
    assert.equal(ctcStateFor('Noida, Delhi NCR'), 'Uttar Pradesh');
    assert.equal(ctcStateFor('Gurgaon, Delhi NCR'), '');
    assert.equal(ctcStateFor('Bengaluru'), 'Karnataka');
    assert.deepEqual(workbookProfessionalTax('Karnataka', 50000, false), [200, 300]);
    assert.deepEqual(workbookProfessionalTax('Maharashtra', 25000, true), [0, 0]);
    for (const state of CTC_STATES) {
        const [basicFloor, vda] = CTC_WAGES[state].Skilled!;
        const lines = calculateCtc(4_000_000, { ...mp, state, basicFloor, vda })!;
        assert.equal(ctcTotals(lines).annual, 4_000_000, state);
        assert.equal(ctcReviewIssue(lines, 4_000_000, basicFloor, vda), '');
        assert.match(ctcReviewIssue({ ...lines, 'Basic pay': 1 }, 4_000_000, basicFloor, vda), /wage floors/);
        assert.equal(calculateCtc(1, { ...mp, state, basicFloor, vda }), null);
    }
});

test('searches both sides of the ESI threshold and keeps continuing coverage selectable', () => {
    const auto = calculateCtc(288708, mp)!;
    assert.ok(ctcTotals(auto).gross > 21000);
    assert.equal(auto['Employer ESI'], 0);
    const continuing = calculateCtc(288708, { ...mp, esi: 'continuing' })!;
    assert.ok(continuing['Employer ESI'] > 0);
    assert.equal(ctcTotals(continuing).annual, 288708);
});

test('keeps the approved CTC exact after editing a cost that cannot be split evenly into 12 months', () => {
    const lines = calculateCtc(579996, mp)!;
    const updated = balancePersonalAllowance({ ...lines, Gratuity: 1000.03 }, 579996)!;
    assert.equal(ctcTotals(updated).annual, 579996);
    assert.equal(updated.Gratuity, 1000.03);
    assert.ok(updated['Personal allowance'] < lines['Personal allowance']);
    assert.equal(balancePersonalAllowance({ ...lines, Gratuity: 579996 }, 579996), null);
});
