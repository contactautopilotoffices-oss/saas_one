'use client';

import { useId, type ReactNode } from 'react';
import type { ApprovalDetails, ApprovalPacket } from '@/backend/lib/candidates/candidate-approval-types';
import {
    calculateCompensation, CTC_MODES, CTC_REVIEW_ROWS, CTC_ROWS, CTC_SKILLS, CTC_STATES, CTC_WAGES,
    ctcRound, ctcStateFor, ctcTargetMonthly, ctcTotals, ctcWageSource, DEFAULT_CTC_FORM,
    type CtcBreakup, type CtcField, type CtcInputs, type CtcScenario, type CtcSkill, type CtcState,
} from '@/backend/lib/candidates/ctc-calculator';
import { INPUT } from './ui';

type SalaryDraft = Omit<CtcInputs, 'state' | 'basicFloor' | 'vda'> & {
    state: CtcState | ''; skill: CtcSkill | ''; basicFloor: string; vda: string; scenario: CtcScenario;
};

export function salaryDraft(details: ApprovalDetails, packet?: ApprovalPacket | null): SalaryDraft {
    const saved = packet?.salaryDraft ?? packet?.compensation;
    const prior = packet?.breakup;
    const [, stateRow, skillRow, basicRow, vdaRow] = CTC_REVIEW_ROWS;
    const state = saved?.inputs.state ?? CTC_STATES[prior?.[stateRow] ?? -1] ?? ctcStateFor(details.location);
    const skill = saved?.skill ?? CTC_SKILLS[prior?.[skillRow] ?? -1] ?? '';
    const wage = state && skill ? CTC_WAGES[state][skill] : undefined;
    const old = saved?.scenario;
    return {
        pf: true, esi: 'auto', maharashtraExemption: false, statutoryBonus: false, mediclaim: 408, otherDeductions: 0,
        payrollMonth: Number(details.joiningDate.slice(5, 7)) || Number(new Intl.DateTimeFormat('en', { month: 'numeric', timeZone: 'Asia/Kolkata' }).format(new Date())),
        ...saved?.inputs,
        gender: saved?.inputs.gender ?? (saved?.inputs.maharashtraExemption ? 'Female' : 'Other'),
        state, skill, basicFloor: String(saved?.inputs.basicFloor ?? prior?.[basicRow] ?? wage?.[0] ?? ''),
        vda: String(saved?.inputs.vda ?? prior?.[vdaRow] ?? wage?.[1] ?? ''),
        scenario: old ? {
            ...old, hikePercent: old.hikePercent ?? (old.mode.endsWith('Hike') ? old.target : undefined),
            ctcIncrease: old.ctcIncrease ?? (old.mode === 'ctcIncrease' ? old.target : undefined),
        } : { mode: 'annualCtc', target: Number(details.proposedCtc) || NaN, previousAnnual: Number(details.previousCtc) || undefined },
    };
}

export function salaryCalculation(draft: SalaryDraft) {
    const { skill, scenario, state, basicFloor, vda, ...options } = draft;
    if (!state || !skill || !(Number(basicFloor) > 0) || vda === '') return null;
    if ((scenario.mode === 'grossHike' || scenario.mode === 'ctcHike') && scenario.hikePercent === undefined ||
        scenario.mode === 'ctcIncrease' && scenario.ctcIncrease === undefined) return null;
    const inputs = { ...options, state, basicFloor: Number(basicFloor), vda: Number(vda) };
    const calculation = calculateCompensation(scenario, inputs);
    return calculation ? { ...calculation, compensation: { inputs, skill, scenario: { ...scenario, target: Number.isFinite(scenario.target) ? scenario.target : 0 } } } : null;
}

export const salaryMoney = (amount: number) => `₹${ctcRound(amount).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

export function SalaryTotals({ lines }: { lines: CtcBreakup }) {
    const t = ctcTotals(lines);
    return <dl aria-live="polite" className="grid grid-cols-2 gap-2 rounded-xl bg-indigo-50/60 p-3 text-sm sm:grid-cols-4 dark:bg-indigo-500/10">
        {([['Annual CTC', t.annual], ['Monthly CTC', t.annual / 12], ['Monthly gross', t.gross], ['Monthly in-hand', t.net]] as const)
            .map(([label, value]) => <div key={label}><dt className="text-text-secondary">{label}</dt><dd className="font-semibold">{salaryMoney(value)}</dd></div>)}
    </dl>;
}

const earnings = [
    ['Basic', CTC_ROWS.earnings[0], 'Greater of statutory/basic floor or (50% gross − VDA)'],
    ['VDA', CTC_ROWS.earnings[1], 'From state-wise October payroll or historical source'],
    ['HRA', CTC_ROWS.earnings[2], 'Up to 50% of Basic subject to gross balance'],
    ['LTA', CTC_ROWS.earnings[3], '10% Basic if gross ≥ ₹50,000 and residual permits'],
    ['Conveyance / Personal Allowance', CTC_ROWS.earnings[5], 'Balancing amount'],
    ['Statutory Bonus', CTC_ROWS.earnings[4], 'Optional 8.33% statutory basic at gross ≤ ₹21,000; review eligibility'],
];
const deductions = [
    ['Provident Fund', CTC_ROWS.deductions[0], 'PF at 12% of PF wages up to ₹25,000 ceiling; company setting'],
    ['ESIC', CTC_ROWS.deductions[1], '0.75% eligible gross; review continuity exceptions'],
    ['Professional Tax', CTC_ROWS.deductions[6], 'State slab; can manually override'],
    ['LWF / other fixed deduction', CTC_ROWS.deductions[5], 'User input; also use this for other deductions'],
];
const employer = [
    ['Employer Provident Fund', CTC_ROWS.benefits[0], '12% PF wages up to ₹25,000 ceiling'],
    ['PF Admin + EDLI', CTC_ROWS.benefits[2], '1% PF wages, based on recent annexure'],
    ['ESIC Employer', CTC_ROWS.benefits[1], '3.25% gross if eligible'],
    ['Medical Insurance', CTC_ROWS.benefits[3], 'Monthly company cost'],
];
const rowClass = 'border-b border-border-subtle [&>*]:px-2 [&>*]:py-2';
const headerClass = 'bg-indigo-50/80 font-semibold text-text-primary dark:bg-indigo-400/10';
const editClass = `${INPUT} bg-amber-50 dark:bg-amber-400/10`;

export function SalaryCalculator({ draft, onChange, approved, fields = DEFAULT_CTC_FORM }: {
    draft: SalaryDraft; onChange: (draft: SalaryDraft) => void; approved: ApprovalDetails; fields?: CtcField[];
}) {
    const { state, skill, scenario } = draft;
    const inputId = useId();
    const calculation = salaryCalculation(draft);
    const lines = calculation?.lines;
    const totals = lines && ctcTotals(lines);
    const issue = calculation?.issue;
    const paySource = state && skill ? ctcWageSource(state, skill) : 'Choose state and wage skill category';
    const warnings = totals ? ([['Annual CTC', totals.annual, approved.proposedCtc], ['Monthly gross', totals.gross, approved.joiningGrossMonthly],
        ['Monthly in-hand', totals.net, approved.proposedSalary]] as const).flatMap(([label, actual, baseline]) => {
            const diff = ctcRound(actual - Number(baseline));
            return Number(baseline) > 0 && Math.abs(diff) > 0.05 ? [`${label} is ${salaryMoney(Math.abs(diff))} ${diff > 0 ? 'above' : 'below'} the approved amount.`] : [];
        }) : [];
    const change = (patch: Partial<SalaryDraft>) => onChange({ ...draft, ...patch });
    const updateScenario = (patch: Partial<CtcScenario>) => change({ scenario: { ...scenario, ...patch } });
    const selectWage = (nextState: SalaryDraft['state'], nextSkill: SalaryDraft['skill']) => {
        const wage = nextState && nextSkill ? CTC_WAGES[nextState][nextSkill] : undefined;
        change({ state: nextState, skill: nextSkill, basicFloor: String(wage?.[0] ?? ''), vda: String(wage?.[1] ?? '') });
    };
    function input(field: CtcField) {
        const { key, required } = field;
        const id = `${inputId}-${key}`;
        const number = (value: number | string | undefined, set: (value: string) => void, options: { min?: number; required?: boolean; disabled?: boolean } = {}) =>
            <input id={id} className={editClass} type="number" step="0.01" min={options.min} required={options.required ?? required}
                disabled={options.disabled} value={typeof value === 'number' && !Number.isFinite(value) ? '' : value ?? ''} onChange={e => set(e.target.value)} />;
        const choice = (value: string, options: readonly string[], set: (value: string) => void, empty?: string) =>
            <select id={id} className={editClass} value={value} required={required} onChange={e => set(e.target.value)}>
                {empty && <option value="">{empty}</option>}{options.map(option => <option key={option}>{option}</option>)}
            </select>;
        const yesNo = (value: boolean, set: (value: boolean) => void) => choice(value ? 'Yes' : 'No', ['Yes', 'No'], next => set(next === 'Yes'));
        const scenarioNumber = (key: 'previousGross' | 'previousAnnual' | 'hikePercent' | 'ctcIncrease', active: boolean, min?: number) =>
            number(scenario[key], value => updateScenario({ [key]: value === '' ? undefined : Number(value) }), { min, required: active });
        switch (key) {
            case 'mode': return <select id={id} className={editClass} value={scenario.mode} onChange={e => updateScenario({ mode: e.target.value as CtcScenario['mode'] })}>
                {Object.entries(CTC_MODES).map(([key, name]) => <option key={key} value={key}>{name}</option>)}</select>;
            case 'target': return number(scenario.target, value => updateScenario({ target: value === '' ? NaN : Number(value) }),
                { min: 0, required: ['annualCtc', 'monthlyCtc', 'gross', 'net'].includes(scenario.mode) });
            case 'previousGross': return scenarioNumber(key, scenario.mode === 'grossHike', 0);
            case 'previousAnnual': return scenarioNumber(key, scenario.mode === 'ctcHike' || scenario.mode === 'ctcIncrease', 0);
            case 'hikePercent': return scenarioNumber(key, scenario.mode === 'grossHike' || scenario.mode === 'ctcHike', -100);
            case 'ctcIncrease': return scenarioNumber(key, scenario.mode === 'ctcIncrease');
            case 'state': return choice(state, CTC_STATES, next => selectWage(next as SalaryDraft['state'], skill), 'Select state');
            case 'skill': return <select id={id} className={editClass} required value={skill} onChange={e => selectWage(state, e.target.value as SalaryDraft['skill'])}>
                <option value="">Select wage skill category</option>{CTC_SKILLS.map(value => <option key={value} value={value}>
                    {value === 'Semi-skilled' ? 'Semiskilled' : value === 'Highly skilled' ? 'Highly Skilled' : value}
                </option>)}</select>;
            case 'gender': return choice(draft.gender ?? 'Other', ['Male', 'Female', 'Other'], value => change({ gender: value as CtcInputs['gender'] }));
            case 'pf': return yesNo(draft.pf, pf => change({ pf }));
            case 'esi': return yesNo(draft.esi === 'auto', covered => change({ esi: covered ? 'auto' : 'off' }));
            case 'statutoryBonus': return yesNo(draft.statutoryBonus, statutoryBonus => change({ statutoryBonus }));
            case 'payrollMonth': return choice(String(draft.payrollMonth), Array.from({ length: 12 }, (_, i) => String(i + 1)), value => change({ payrollMonth: Number(value) }));
            case 'ptSetting': return choice(draft.ptOverride === undefined ? 'Auto' : 'Override', ['Auto', 'Override'], value => change({ ptOverride: value === 'Override' ? 0 : undefined }));
            case 'ptOverride': return number(draft.ptOverride ?? 0, value => change({ ptOverride: Number(value) }), { min: 0, disabled: draft.ptOverride === undefined });
            case 'mediclaim': case 'otherDeductions':
                return number(draft[key], value => change({ [key]: Number(value) }), { min: 0 });
            case 'basicFloor': case 'vda': return number(draft[key], value => change({ [key]: value }), { min: 0 });
        }
    }
    const tableRow = (label: string, amount: number | undefined, rule?: string, strong = false, annualOnly = false) =>
        <tr key={label} className={`${rowClass} ${strong ? headerClass : ''}`}>
            <th scope="row" className="text-left font-medium">{label}</th>
            <td className="text-right tabular-nums">{amount === undefined ? '—' : salaryMoney(annualOnly ? amount / 12 : amount)}</td>
            <td className="text-right tabular-nums">{amount === undefined ? '—' : salaryMoney(annualOnly ? amount : amount * 12)}</td>
            <td className="text-xs text-text-secondary">{rule}</td>
        </tr>;
    const group = (title: string, rows: string[][], annual = false) => <>
        <tr className={`${rowClass} ${headerClass}`}><th colSpan={4} scope="colgroup" className="text-left">{title}</th></tr>
        {rows.map(([label, key, rule]) => tableRow(label, lines?.[key], rule, false, annual))}
    </>;
    const summary: [string, ReactNode][] = [
        ['Target monthly metric', totals && salaryMoney(ctcTargetMonthly(scenario))],
        ['Calculated monthly gross', calculation && salaryMoney(calculation.targetGross)],
        ['In-hand / month', totals && salaryMoney(totals.net)],
        ['CTC / year', totals && salaryMoney(totals.annual)],
        ['CTC / month', totals && salaryMoney(totals.annual / 12)],
        ['Effective gross hike %', calculation && `${(scenario.previousGross ? (calculation.targetGross / scenario.previousGross - 1) * 100 : 0).toFixed(1)}%`],
        ['Effective annual CTC hike %', totals && `${(scenario.previousAnnual ? (totals.annual / scenario.previousAnnual - 1) * 100 : 0).toFixed(1)}%`],
        ['Wage compliance check', issue || (totals ? 'CHECK SOURCE STATUS' : '—')],
        ['State wage source', paySource],
        ['PF ceiling and formula', '₹25,000 PF wage cap / 12% employee + 12% employer'],
        ['Important', '₹0 gross or missing wage reference = do not issue offer'],
        ['Offer readiness', issue || !totals ? 'STOP / REVIEW' : 'PRELIMINARY ONLY'],
    ];
    return <section aria-label="CTC negotiation calculator" className="space-y-3 rounded-xl border border-border-subtle p-3">
        <h4 className="font-semibold tracking-wide">WORKSQUARE · {state ? state.toUpperCase() + ' · ' : ''}CTC NEGOTIATION CALCULATOR</h4>
        <p className="text-sm">Designation / Candidate <strong>{approved.profile} · {approved.candidateName}</strong>{approved.location && <> · {approved.location}</>}</p>
        <p className="text-sm">Approved annual CTC <strong>{salaryMoney(Number(approved.proposedCtc))}</strong>
            {Number(approved.joiningGrossMonthly) > 0 && <> · Approved monthly gross <strong>{salaryMoney(Number(approved.joiningGrossMonthly))}</strong></>}
            {Number(approved.proposedSalary) > 0 && <> · Approved monthly in-hand <strong>{salaryMoney(Number(approved.proposedSalary))}</strong></>}
        </p>
        {warnings.length > 0 && <ul role="status" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-400/15 dark:text-amber-200">
            {warnings.map(warning => <li key={warning}>{warning}</li>)}
        </ul>}
        <div className="grid gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(18rem,2fr)]">
            <div className="min-w-0 overflow-x-auto rounded-lg border border-border-subtle">
                <table className="w-full min-w-[30rem] text-sm">
                    <thead className={headerClass}><tr className={`${rowClass} text-left`}><th scope="col">Components in salary</th><th scope="col">Per month (₹)</th><th scope="col">Per annum (₹)</th><th scope="col">Remarks / Rule</th></tr></thead>
                    <tbody>
                        {earnings.map(([label, key, rule]) => tableRow(label, lines?.[key], rule))}
                        {tableRow('GROSS TOTAL (A)', totals?.gross, 'Gross amount is controllable / back-solved', true)}
                        {group('DEDUCTION FROM EMPLOYEE', deductions)}
                        {tableRow('TOTAL DEDUCTION (B)', totals?.deductions, undefined, true)}
                        {tableRow('SALARY IN-HAND (A-B)', totals?.net, undefined, true)}
                        {group('EMPLOYER CONTRIBUTIONS', employer, true)}
                        {tableRow('TOTAL EMPLOYER CONTRIBUTION', totals?.benefits, undefined, true, true)}
                        {tableRow('TOTAL CTC (A+C)', totals?.annual, 'Annual CTC includes 12 months; excludes variable payout', true, true)}
                    </tbody>
                </table>
                <p className="px-3 py-2 text-xs text-text-secondary">For negotiation use only. Check the latest state and zone wage rates, PF and ESIC coverage, professional tax, bonus eligibility, appointment terms, TDS, gratuity and site rules before issuing an official annexure.</p>
            </div>
            <div className="order-first lg:order-none">
                <h5 className={`rounded-t-lg px-3 py-2 text-sm ${headerClass}`}>NEGOTIATION INPUTS · EDIT YELLOW CELLS</h5>
                <div className="grid gap-2 border border-border-subtle p-2">
                    {fields.filter(field => field.visible).map(field => <div key={field.key} className="grid grid-cols-[1fr_minmax(6rem,1fr)] items-center gap-2 text-sm">
                        <label htmlFor={`${inputId}-${field.key}`}>{field.label}</label>{input(field)}
                    </div>)}
                </div>
                <dl aria-live="polite" className="divide-y divide-border-subtle rounded-b-lg border border-t-0 border-border-subtle text-sm">
                    {summary.map(([label, value]) => <div key={label} className="grid grid-cols-2 gap-2 px-2 py-1.5"><dt>{label}</dt><dd className="font-semibold">{value ?? '—'}</dd></div>)}
                </dl>
            </div>
        </div>
    </section>;
}
