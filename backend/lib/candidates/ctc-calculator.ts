export const CTC_STATES = ['Maharashtra', 'Madhya Pradesh', 'West Bengal', 'Uttar Pradesh', 'Delhi', 'Karnataka'] as const;
export const CTC_SKILLS = ['Unskilled', 'Semi-skilled', 'Skilled', 'Highly skilled'] as const;
export type CtcState = typeof CTC_STATES[number];
export type CtcSkill = typeof CTC_SKILLS[number];
type Wage = [basic: number, vda: number];

// WorkSquare workbook samples. HR confirms the wage schedule for the actual site before sharing.
export const CTC_WAGES: Record<CtcState, Partial<Record<CtcSkill, Wage>>> = {
    Maharashtra: { Unskilled: [10021, 4134], 'Semi-skilled': [10856, 4134], Skilled: [11632, 4134] },
    'Madhya Pradesh': { 'Semi-skilled': [7057, 3975], Skilled: [12294, 2850] },
    'West Bengal': { Skilled: [12777, 0] },
    'Uttar Pradesh': { Unskilled: [15876, 1031], Skilled: [15876, 992] },
    Delhi: { Skilled: [17991, 4420] },
    Karnataka: { Unskilled: [21251, 1031], 'Semi-skilled': [25714, 1031], Skilled: [28285, 1031], 'Highly skilled': [15423.4, 3518.4] },
};

export function ctcStateFor(location: string): CtcState | '' {
    // Delhi NCR spans states. A site in a specific city takes precedence over “Delhi NCR”.
    if (/\b(noida|greater noida|ghaziabad|lucknow|kanpur|uttar pradesh)\b/i.test(location)) return 'Uttar Pradesh';
    if (/\b(gurugram|gurgaon|faridabad|haryana|delhi ncr)\b/i.test(location)) return '';
    return CTC_STATES.find(state => location.toLowerCase().includes(state.toLowerCase()))
        ?? (/\b(mumbai|navi mumbai|pune|thane|nagpur)\b/i.test(location) ? 'Maharashtra'
            : /\b(indore|bhopal)\b/i.test(location) ? 'Madhya Pradesh'
            : /\b(kolkata|howrah)\b/i.test(location) ? 'West Bengal'
            : /\b(bangalore|bengaluru|mysore|mysuru|mangaluru)\b/i.test(location) ? 'Karnataka' : '');
}

export const CTC_ROWS = {
    earnings: ['Basic pay', 'Variable dearness allowance', 'House rent allowance', 'Leave travel allowance', 'Statutory bonus', 'Personal allowance'],
    deductions: ['Employee PF', 'Employee ESI', 'Professional tax (monthly average)', 'Employee welfare fund (monthly average)', 'TDS (estimated)', 'Other deductions', 'Professional tax'],
    benefits: ['Employer PF', 'Employer ESI', 'PF administration and EDLI', 'Medical insurance', 'Employer welfare fund', 'Gratuity', 'Other benefits', 'Annual CTC rounding adjustment'],
};
export const CTC_BONUSES = { performanceBonus: 'Performance bonus', joiningBonus: 'Joining bonus (one-time)' } as const;
const [BASIC, VDA, HRA, LTA, BONUS, PERSONAL] = CTC_ROWS.earnings;
const [PF, ESI, , , , OTHER_DEDUCTION, PT] = CTC_ROWS.deductions;
const [ER_PF, ER_ESI, ADMIN, MEDICAL, , , , ADJUSTMENT] = CTC_ROWS.benefits;
export const CTC_SNAPSHOT = 'CTC calculator snapshot';
export const CTC_REVIEW_ROWS = [CTC_SNAPSHOT, 'CTC work state', 'CTC wage category', 'CTC basic floor', 'CTC VDA floor'];
export type CtcBreakup = Record<string, number>;
export const ctcSnapshot = (lines: CtcBreakup | null | undefined) => lines?.[CTC_SNAPSHOT] === 1;
export const ctcRound = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;
export const CTC_MAX_ROUNDING = 24;
const total = (rows: string[], lines: CtcBreakup) => ctcRound(rows.reduce((sum, name) => sum + (lines[name] ?? 0), 0));

export function ctcTotals(lines: CtcBreakup) {
    const gross = total(CTC_ROWS.earnings, lines);
    const deductions = total(CTC_ROWS.deductions, lines);
    const benefits = total(CTC_ROWS.benefits, lines);
    return { gross, deductions, benefits, net: ctcRound(gross - deductions), annual: ctcRound(gross * 12 + benefits + total(Object.values(CTC_BONUSES), lines)) };
}

export function approvedPayIssue(approved: { proposedCtc?: string; joiningGrossMonthly?: string; proposedSalary?: string },
    totals: { annual: number; gross: number; net: number }): string {
    const amounts = [
        ['Annual CTC', totals.annual, approved.proposedCtc],
        ['Monthly gross', totals.gross, approved.joiningGrossMonthly],
        ['Monthly in-hand', totals.net, approved.proposedSalary],
    ] as const;
    if (!(Number(approved.proposedCtc) > 0)) return 'Record a positive approved annual CTC first.';
    return amounts.flatMap(([label, actual, baseline]) => {
        const target = Number(baseline);
        if (baseline == null || String(baseline).trim()==='') return [];
        if (!Number.isFinite(target) || !Number.isFinite(actual)) return [label+' needs a valid amount.'];
        const difference = ctcRound(actual - target);
        return difference ? [`${label} is ₹${Math.abs(difference).toLocaleString('en-IN')} ${difference > 0 ? 'above' : 'below'} the approved amount.`] : [];
    }).join(' ');
}

export function balancePersonalAllowance(lines: CtcBreakup, annual: number): CtcBreakup | null {
    const gap = Math.round((annual - ctcTotals(lines).annual + (lines[ADJUSTMENT] ?? 0)) * 100);
    const cents = Math.round(lines[PERSONAL] * 100) + Math.floor(gap / 12);
    if (!Number.isFinite(cents) || cents < 0) return null;
    return { ...lines, [PERSONAL]: cents / 100, [ADJUSTMENT]: (gap - 12 * Math.floor(gap / 12)) / 100 };
}

export function workbookProfessionalTax(state: CtcState, gross: number, exemption: boolean): [regular: number, february: number] {
    switch (state) {
        case 'Maharashtra': return exemption && gross <= 25_000 || gross <= 7500 ? [0, 0] : gross <= 10_000 ? [175, 175] : [200, 300];
        case 'Madhya Pradesh': return gross <= 18_750 ? [0, 0] : gross <= 25_000 ? [125, 125] : gross <= 33_333 ? [167, 167] : [208, 212];
        case 'West Bengal': return gross <= 10_000 ? [0, 0] : gross <= 15_000 ? [110, 110] : gross <= 25_000 ? [130, 130] : gross <= 40_000 ? [150, 150] : [200, 300];
        case 'Karnataka': return gross >= 25_000 ? [200, 300] : [0, 0];
        default: return [0, 0];
    }
}

export type CtcInputs = {
    state: CtcState;
    basicFloor: number;
    vda: number;
    pf: boolean;
    esi: 'auto' | 'off';
    gender?: 'Male' | 'Female' | 'Other';
    maharashtraExemption: boolean;
    statutoryBonus: boolean;
    mediclaim: number;
    payrollMonth: number;
    employeePfOverride?: number;
    employeeEsiOverride?: number;
    ptOverride?: number;
    otherDeductions: number;
    performanceBonus?: number;
    joiningBonus?: number;
};

export const CTC_MODES = {
    net: 'Monthly In-hand', gross: 'Monthly Gross', monthlyCtc: 'Monthly CTC', annualCtc: 'Annual CTC',
    grossHike: 'Hike % on Gross', ctcHike: 'Hike % on CTC', ctcIncrease: 'CTC Hike ₹',
} as const;
export type CtcMode = keyof typeof CTC_MODES;
export type CtcScenario = {
    mode: CtcMode;
    target: number;
    previousGross?: number;
    previousAnnual?: number;
    hikePercent?: number;
    ctcIncrease?: number;
};

export const CTC_INPUT_LABELS = {
    mode: 'Calculation mode', target: 'Target amount (₹)', previousGross: 'Existing Monthly Gross (₹)',
    hikePercent: 'Hike percentage', previousAnnual: 'Existing Annual CTC (₹)', skill: 'Wage skill category',
    gender: 'Gender', pf: 'PF covered?', state: 'State', payrollMonth: 'Payroll month (1–12)',
    mediclaim: 'Medical insurance / month', ptSetting: 'PT setting', statutoryBonus: 'Statutory bonus?',
    esi: 'ESIC covered?', ptOverride: 'PT override / month', otherDeductions: 'Other deductions / month',
    ctcIncrease: 'CTC hike amount (annual ₹)', basicFloor: 'Basic floor (₹)', vda: 'VDA floor (₹)',
} as const;
export type CtcFieldKey = keyof typeof CTC_INPUT_LABELS;
export type CtcField = { key: CtcFieldKey; label: string; visible: boolean; required: boolean };
export const CTC_REQUIRED_FIELDS: CtcFieldKey[] = ['mode', 'target', 'previousGross', 'hikePercent', 'previousAnnual', 'skill', 'state', 'ctcIncrease', 'basicFloor', 'vda'];
export const DEFAULT_CTC_FORM: CtcField[] = (Object.keys(CTC_INPUT_LABELS) as CtcFieldKey[]).map(key => ({
    key, label: CTC_INPUT_LABELS[key], visible: true, required: CTC_REQUIRED_FIELDS.includes(key),
}));

export const ctcWageSource = (state: CtcState, skill: CtcSkill) => !CTC_WAGES[state][skill] ? 'MISSING - UPDATE WAGE MASTER'
    : state === 'Karnataka' || (state === 'Maharashtra' || state === 'Uttar Pradesh') && skill === 'Unskilled' || state === 'Madhya Pradesh' && skill === 'Semi-skilled'
        ? 'VERIFY MINIMUM WAGES' : 'PAYROLL SNAPSHOT - VERIFY LAW';

function payrollCosts(gross: number, input: CtcInputs) {
    const basic = Math.max(input.basicFloor, Math.round(gross / 2) - input.vda);
    const pfWage = Math.min(basic + input.vda, 25_000);
    const employerPf = input.pf ? Math.round(pfWage * 0.12) : 0;
    const esi = input.esi === 'auto' && gross <= 21_000;
    const [pt, ptFeb] = workbookProfessionalTax(input.state, gross, input.gender ? input.gender === 'Female' : input.maharashtraExemption);
    return {
        basic, employerPf, employeePf: input.employeePfOverride ?? employerPf,
        employeeEsi: input.employeeEsiOverride ?? (esi ? Math.ceil(gross * 0.0075) : 0),
        employerEsi: esi ? Math.round(gross * 0.0325) : 0,
        admin: input.pf ? Math.round(pfWage * 0.01) : 0,
        pt: input.ptOverride ?? (input.payrollMonth === 2 ? ptFeb : pt),
    };
}

function salaryLines(gross: number, input: CtcInputs): CtcBreakup {
    const { basic, employerPf, employeePf, employeeEsi, employerEsi, admin, pt } = payrollCosts(gross, input);
    const bonus = input.statutoryBonus && gross <= 21_000 ? Math.round(input.basicFloor * 0.0833) : 0;
    const left = gross - basic - input.vda - bonus;
    const hra = Math.min(Math.max(0, left), Math.round(basic * 0.5));
    const lta = gross >= 50_000 ? Math.min(Math.max(0, left - hra), Math.round(basic * 0.1)) : 0;
    const personal = Math.max(0, left - hra - lta);
    return {
        [CTC_SNAPSHOT]: 1, [BASIC]: basic, [VDA]: input.vda, [HRA]: hra, [LTA]: lta, [BONUS]: bonus, [PERSONAL]: personal,
        [PF]: employeePf, [ESI]: employeeEsi, [PT]: pt, [OTHER_DEDUCTION]: input.otherDeductions,
        [ER_PF]: employerPf * 12, [ER_ESI]: employerEsi * 12, [ADMIN]: admin * 12, [MEDICAL]: input.mediclaim * 12,
        ...(input.performanceBonus ? { [CTC_BONUSES.performanceBonus]: input.performanceBonus } : {}),
        ...(input.joiningBonus ? { [CTC_BONUSES.joiningBonus]: input.joiningBonus } : {}),
    };
}

export function calculateCompensation({ mode, target, previousAnnual = 0, previousGross = 0, hikePercent, ctcIncrease }: CtcScenario, input: CtcInputs, exactAnnual=false) {
    const amount = mode === 'grossHike' || mode === 'ctcHike' ? hikePercent ?? target : mode === 'ctcIncrease' ? ctcIncrease ?? target : target;
    if (!Number.isFinite(amount) || input.basicFloor <= 0) return null;
    const result = (gross: number) => {
        const lines = salaryLines(gross, input);
        const totals = ctcTotals(lines);
        const issue = gross < input.basicFloor + input.vda ? 'The target is below the wage floor.'
            : Math.abs(totals.gross - gross) > 1 ? 'The earnings do not fit the target gross pay.'
            : totals.net < 0 ? 'The deductions exceed monthly gross pay.' : '';
        return { lines, issue, targetGross: gross };
    };
    if (mode === 'gross') return amount > 0 ? result(amount) : null;
    if (mode === 'grossHike') return previousGross > 0 && amount > -100 ? result(previousGross * (1 + amount / 100)) : null;
    if ((mode === 'ctcHike' || mode === 'ctcIncrease') && previousAnnual <= 0) return null;
    const targetMonthly = ctcTargetMonthly({ mode, target, previousAnnual, hikePercent, ctcIncrease });
    if (targetMonthly <= 0) return null;
    const bonusMonthly = mode === 'net' ? 0 : ((input.performanceBonus ?? 0) + (input.joiningBonus ?? 0)) / 12;
    const metric = targetMonthly - bonusMonthly;
    if (metric <= 0) return { ...result(0), issue: 'The bonuses must be less than the first-year CTC target.' };

    // Excel rows 48–71 use 24 midpoints and then round the final gross to whole rupees.
    let low = 0;
    let high = 1_000_000;
    let gross = 0;
    for (let i = 0; i < 24; i++) {
        gross = (low + high) / 2;
        const { employerPf, employeePf, employeeEsi, employerEsi, admin, pt } = payrollCosts(gross, input);
        const value = mode === 'net' ? gross - employeePf - employeeEsi - pt - input.otherDeductions
            : gross + employerPf + admin + employerEsi + input.mediclaim;
        if (value < metric) low = gross;
        else high = gross;
    }
    const calculated = result(Math.round(gross));
    const annual = ctcRound(targetMonthly * 12);
    if ((bonusMonthly>0 || exactAnnual) && mode !== 'net' && !calculated.issue && annual!==ctcTotals(calculated.lines).annual && Math.abs(annual - ctcTotals(calculated.lines).annual) <= CTC_MAX_ROUNDING) {
        const lines = balancePersonalAllowance(calculated.lines, annual);
        if (lines) {
            const totals = ctcTotals(lines);
            if (totals.gross >= input.basicFloor + input.vda && totals.net >= 0) return { ...calculated, lines, targetGross: totals.gross };
        }
    }
    return calculated;
}

export function ctcTargetMonthly({ mode, target, previousAnnual = 0, hikePercent, ctcIncrease }: CtcScenario) {
    if (mode === 'annualCtc') return target / 12;
    if (mode === 'ctcHike') return previousAnnual * (1 + (hikePercent ?? target) / 100) / 12;
    if (mode === 'ctcIncrease') return (previousAnnual + (ctcIncrease ?? target)) / 12;
    return mode === 'gross' || mode === 'grossHike' ? 0 : target;
}

export function calculateCtc(annual: number, input: CtcInputs) {
    const calculated = calculateCompensation({ mode: 'annualCtc', target: annual }, input);
    return calculated && !calculated.issue ? calculated.lines : null;
}

export function ctcReviewIssue(lines: CtcBreakup, annual: number, basicFloor: number, vdaFloor: number) {
    const sums = ctcTotals(lines);
    if (basicFloor <= 0 || (lines[BASIC] ?? 0) < basicFloor || (lines[VDA] ?? -1) < vdaFloor) return 'Basic pay and VDA must meet the confirmed wage floors.';
    if (ctcRound(sums.annual - annual) !== 0 || sums.net < 0 || (lines[ADJUSTMENT] ?? 0) > CTC_MAX_ROUNDING) {
        return 'The annual calculator total must match the approved CTC and take-home must be zero or higher.';
    }
    return '';
}
