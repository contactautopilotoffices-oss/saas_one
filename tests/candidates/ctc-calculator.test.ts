import assert from 'node:assert/strict';
import test from 'node:test';
import { approvedPayIssue, balancePersonalAllowance, calculateCompensation, calculateCtc, CTC_STATES, CTC_WAGES, ctcReviewIssue, ctcStateFor, ctcTotals, type CtcInputs, type CtcScenario, type CtcState } from '../../backend/lib/candidates/ctc-calculator';

function inputs(state: CtcState): CtcInputs {
    const [basicFloor, vda] = CTC_WAGES[state].Skilled!;
    return { state, basicFloor, vda, pf: true, esi: 'auto', maharashtraExemption: false, statutoryBonus: false, mediclaim: 408,
        payrollMonth: 11, otherDeductions: 0 };
}
const mp = inputs('Madhya Pradesh');

test('matches the cached Basic, HRA, monthly tax, gross, take-home and CTC cells on all six Excel tabs', () => {
    // Cached cells B8, B10, B19, B14, B22, B31 and C31 from the supplied workbook.
    const examples = [
        [11632, 5816, 200, 30000, 27908, 32458, 389496],
        [19650, 9825, 208, 45000, 42092, 48333, 579996],
        [22500, 11250, 200, 45000, 42100, 48333, 579996],
        [21508, 10754, 0, 45000, 42300, 48333, 579996],
        [18080, 9040, 0, 45000, 42300, 48333, 579996],
        [28285, 14143, 200, 50000, 46800, 53658, 643896],
    ];
    for (const [index, state] of CTC_STATES.entries()) {
        const expected = examples[index];
        const result = calculateCompensation({ mode: 'gross', target: expected[3] }, inputs(state))!;
        const { lines } = result;
        const { gross, net, annual } = ctcTotals(lines);
        assert.equal(result.issue, '');
        assert.deepEqual([lines['Basic pay'], lines['House rent allowance'], lines['Professional tax'], gross, net, annual / 12, annual], expected, state);
    }
});

test('all seven modes reach the same Excel example from equivalent inputs', () => {
    const modes: CtcScenario[] = [
        { mode: 'gross', target: 45000 }, { mode: 'net', target: 42092 }, { mode: 'monthlyCtc', target: 48333 },
        { mode: 'annualCtc', target: 579996 }, { mode: 'grossHike', target: 30000, hikePercent: 12.5, previousGross: 40000 },
        { mode: 'ctcHike', target: 30000, hikePercent: 50, previousAnnual: 386664 },
        { mode: 'ctcIncrease', target: 30000, ctcIncrease: 50000, previousAnnual: 529996 },
    ];
    for (const scenario of modes) assert.equal(calculateCompensation(scenario, mp)?.targetGross, 45000, scenario.mode);
    assert.equal(ctcTotals(calculateCtc(579997, mp)!).annual, 579996);
    assert.equal(calculateCompensation({ mode: 'grossHike', target: 5 }, mp), null);
    assert.equal(calculateCtc(1, mp), null);
});

test('reserves bonus before HRA, applies ESI rounding and honors payroll month and tax override', () => {
    const lines = calculateCompensation({ mode: 'gross', target: 20000 }, { ...mp, statutoryBonus: true })!.lines;
    assert.equal(lines['Statutory bonus'], 1024);
    assert.equal(lines['House rent allowance'], 3832);
    assert.equal(lines['Employee ESI'], 150);
    assert.equal(lines['Employer ESI'], 650 * 12);
    assert.equal(calculateCompensation({ mode: 'gross', target: 21001 }, mp)!.lines['Employer ESI'], 0);
    assert.equal(calculateCompensation({ mode: 'gross', target: 20000 }, { ...mp, esi: 'off' })!.lines['Employee ESI'], 0);
    const maharashtra = inputs('Maharashtra');
    assert.equal(calculateCompensation({ mode: 'gross', target: 25000 }, { ...maharashtra, gender: 'Female' })!.lines['Professional tax'], 0);
    assert.equal(calculateCompensation({ mode: 'gross', target: 25000 }, { ...maharashtra, gender: 'Other' })!.lines['Professional tax'], 200);
    const feb = calculateCompensation({ mode: 'gross', target: 45000 }, { ...mp, payrollMonth: 2 })!.lines;
    assert.equal(feb['Professional tax'], 212);
    const override = calculateCompensation({ mode: 'gross', target: 45000 }, { ...mp, payrollMonth: 2, ptOverride: 0, otherDeductions: 75 })!.lines;
    assert.equal(ctcTotals(override).net, 42225);
    assert.equal(ctcStateFor('Noida, Delhi NCR'), 'Uttar Pradesh');
    assert.equal(ctcStateFor('Gurgaon, Delhi NCR'), '');
});

test('employee deduction overrides affect both gross and in-hand scenarios', () => {
    const gross = { mode: 'gross', target: 20000 } as const;
    const manual = { ...mp, employeePfOverride: 0, employeeEsiOverride: 75, ptOverride: 40, otherDeductions: 25 };
    const baseline = ctcTotals(calculateCompensation(gross, mp)!.lines);
    const { lines } = calculateCompensation(gross, manual)!;
    assert.deepEqual(ctcTotals(lines), { ...baseline, deductions: 140, net: 19860 });
    assert.deepEqual(calculateCompensation({ mode: 'net', target: 19860 }, manual)?.lines, lines);
    assert.deepEqual(calculateCompensation({ mode: 'annualCtc', target: baseline.annual }, manual)?.lines, lines);
});

test('balances an editable legacy annexure back to its approved amount, including paise', () => {
    const lines = calculateCtc(579996, mp)!;
    const updated = balancePersonalAllowance({ ...lines, Gratuity: 1000.03 }, 579996)!;
    assert.equal(ctcTotals(updated).annual, 579996);
    assert.equal(updated.Gratuity, 1000.03);
    assert.equal(ctcReviewIssue(updated, 579996, mp.basicFloor, mp.vda), '');
    assert.equal(balancePersonalAllowance({ ...lines, Gratuity: 579996 }, 579996), null);
});

test('counts performance and one-time joining bonuses once in first-year CTC', () => {
    const bonuses = { ...mp, performanceBonus: 100000, joiningBonus: 50000 };
    const fixed = calculateCompensation({ mode: 'gross', target: 45000 }, mp)!;
    const inclusive = calculateCompensation({ mode: 'annualCtc', target: 729996 }, bonuses)!;
    assert.deepEqual(ctcTotals(inclusive.lines), { ...ctcTotals(fixed.lines), annual: 729996 });
    assert.equal(inclusive.lines['Performance bonus'], 100000);
    assert.equal(inclusive.lines['Joining bonus (one-time)'], 50000);
    assert.equal(ctcTotals(calculateCompensation({ mode: 'annualCtc', target: 1200000 }, bonuses)!.lines).annual, 1200000);
    assert.equal(ctcTotals(calculateCompensation({ mode: 'net', target: 42092 }, bonuses)!.lines).annual, 729996);
    assert.match(calculateCompensation({ mode: 'annualCtc', target: 150000 }, bonuses)!.issue, /bonuses must be less/);
});

test('checks each approved amount to the paise in both directions', () => {
    const approved = { proposedCtc: '600000', joiningGrossMonthly: '45000', proposedSalary: '42000' };
    const totals = { annual: 600000, gross: 45000, net: 42000 };
    assert.equal(approvedPayIssue(approved, totals), '');
    for (const key of ['annual', 'gross', 'net'] as const) {
        assert.match(approvedPayIssue(approved, { ...totals, [key]: totals[key] + 0.01 }), /0.01 above/);
        assert.match(approvedPayIssue(approved, { ...totals, [key]: totals[key] - 0.01 }), /0.01 below/);
    }
});
