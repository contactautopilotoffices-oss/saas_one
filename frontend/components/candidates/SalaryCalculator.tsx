'use client';

import { Calculator, ChevronDown } from 'lucide-react';
import {
    balancePersonalAllowance, calculateCtc, CTC_REVIEW_ROWS, CTC_ROWS, CTC_SKILLS, CTC_STATES, CTC_WAGES, ctcReviewIssue, ctcSnapshot, ctcStateFor,
    ctcTotals, type CtcBreakup, type CtcInputs, type CtcSkill, type CtcState,
} from '@/backend/lib/candidates/ctc-calculator';
import { BTN_GHOST, INPUT, LABEL } from './ui';

export type SalaryDraft = Omit<CtcInputs, 'state' | 'basicFloor' | 'vda'> & {
    state: CtcState | ''; skill: CtcSkill | ''; basicFloor: string; vda: string; reviewed: boolean; lines: CtcBreakup | null;
};

export function salaryDraft(location: string, prior?: CtcBreakup | null): SalaryDraft {
    const [, state, skill, basic, vda] = CTC_REVIEW_ROWS;
    return { state: CTC_STATES[prior?.[state] ?? -1] ?? ctcStateFor(location), skill: CTC_SKILLS[prior?.[skill] ?? -1] ?? '',
        basicFloor: String(prior?.[basic] ?? ''), vda: String(prior?.[vda] ?? ''), pf: true, esi: 'auto',
        maharashtraExemption: false, statutoryBonus: false, mediclaim: 408, reviewed: false, lines: prior && ctcSnapshot(prior) ? prior : null };
}

const money = (amount: number) => `₹${amount.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const numeric = (value: string) => Math.max(0, Number(value) || 0);

export function draftLines(draft: SalaryDraft, annual: number) {
    return draft.lines ?? (draft.state && draft.basicFloor && draft.vda !== '' ? calculateCtc(annual, {
        ...draft, state: draft.state, basicFloor: numeric(draft.basicFloor), vda: numeric(draft.vda),
    }) : null);
}

export function SalaryTotals({ lines }: { lines: CtcBreakup }) {
    const totals = ctcTotals(lines);
    return <div aria-live="polite" className="grid grid-cols-2 gap-2 rounded-xl bg-indigo-50/60 p-3 text-sm sm:grid-cols-4 dark:bg-indigo-500/10">
        {([['Annual CTC', totals.annual], ['Monthly CTC equivalent', totals.annual / 12], ['Monthly gross', totals.gross],
            [lines['TDS (estimated)'] ? 'Estimated monthly take-home' : 'Est. monthly take-home before TDS', totals.net]] as const)
            .map(([label, value]) => <div key={label}><span className={LABEL}>{label}</span><strong>{money(value)}</strong></div>)}
    </div>;
}

export function SalaryCalculator({ draft, onChange, annual, location, preview }: {
    draft: SalaryDraft; onChange: (draft: SalaryDraft) => void; annual: number; location: string; preview?: boolean;
}) {
    const { state, skill, basicFloor, vda } = draft;
    const lines = draftLines(draft, annual);
    const totals = lines && ctcTotals(lines);
    const issue = lines && ctcReviewIssue(lines, annual, numeric(basicFloor), numeric(vda));
    const balanced = lines && draft.lines && balancePersonalAllowance(lines, annual);
    function assumptions(patch: Partial<SalaryDraft>) {
        onChange({ ...draft, lines: null, reviewed: false, ...patch });
    }
    function select(state: SalaryDraft['state'], skill: SalaryDraft['skill']) {
        const wage = state && skill ? CTC_WAGES[state][skill] : undefined;
        assumptions({ state, skill, basicFloor: String(wage?.[0] ?? ''), vda: String(wage?.[1] ?? '') });
    }

    return <section aria-label="CTC calculator" className="overflow-hidden rounded-2xl border border-indigo-200/70 dark:border-indigo-400/25">
        <div className="flex flex-wrap items-center justify-between gap-3 bg-indigo-50 px-4 py-3 dark:bg-indigo-500/10">
            <div className="flex items-center gap-2 font-semibold"><Calculator className="size-5 text-indigo-600 dark:text-indigo-300" aria-hidden /> CTC calculator</div>
            <span className="text-sm font-medium">{preview ? 'Proposed annual CTC' : 'Approved annual CTC'} · {annual > 0 ? money(annual) : '—'}</span>
        </div>
        <div className="space-y-4 p-4">
            <p className="text-sm text-text-secondary">{location && <>Work location on record is <strong>{location}</strong>. </>}Workbook rates are starting values. Confirm the applicable wages and deductions for the work site.</p>
            <div className="grid gap-3 sm:grid-cols-2">
                <label className="text-sm"><span className={LABEL}>Work state</span><select className={INPUT} value={state} onChange={e => select(e.target.value as SalaryDraft['state'], skill)}>
                    <option value="">Select work state</option>{CTC_STATES.map(value => <option key={value}>{value}</option>)}
                </select></label>
                <label className="text-sm"><span className={LABEL}>Wage skill category</span><select className={INPUT} value={skill} onChange={e => select(state, e.target.value as SalaryDraft['skill'])}>
                    <option value="">Select wage category</option>{CTC_SKILLS.map(value => <option key={value}>{value}</option>)}
                </select></label>
                <label className="text-sm"><span className={LABEL}>Monthly basic wage floor (₹)</span><input className={INPUT} type="number" min={0} step="0.01" value={basicFloor} onChange={e => assumptions({ basicFloor: e.target.value })} /></label>
                <label className="text-sm"><span className={LABEL}>Monthly VDA floor (₹)</span><input className={INPUT} type="number" min={0} step="0.01" value={vda} onChange={e => assumptions({ vda: e.target.value })} /></label>
            </div>
            {state && skill && !CTC_WAGES[state][skill] && <p className="text-sm text-text-secondary">Enter the applicable basic and VDA floors for this category.</p>}
            <details className="rounded-xl border border-border px-3 py-2">
                <summary className="cursor-pointer list-none text-sm font-medium">Calculation settings <ChevronDown className="inline size-4" aria-hidden /></summary>
                <div className="mt-3 grid gap-3 text-sm sm:grid-cols-2">
                    <label><span className={LABEL}>ESI coverage</span><select className={INPUT} value={draft.esi} onChange={e => assumptions({ esi: e.target.value as CtcInputs['esi'] })}>
                        <option value="auto">Use workbook threshold</option><option value="continuing">Continuing coverage</option><option value="off">Exempt or not covered</option>
                    </select></label>
                    <label><span className={LABEL}>Monthly employer medical insurance (₹)</span><input className={INPUT} type="number" min={0} step="0.01" value={draft.mediclaim} onChange={e => assumptions({ mediclaim: numeric(e.target.value) })} /></label>
                    <label><input type="checkbox" checked={draft.pf} onChange={e => assumptions({ pf: e.target.checked })} /> Include PF and EDLI</label>
                    <label><input type="checkbox" checked={draft.statutoryBonus} onChange={e => assumptions({ statutoryBonus: e.target.checked })} /> Include workbook bonus</label>
                    {state === 'Maharashtra' && <label><input type="checkbox" checked={draft.maharashtraExemption} onChange={e => assumptions({ maharashtraExemption: e.target.checked })} /> Apply Maharashtra professional tax exemption up to ₹25,000</label>}
                </div>
            </details>
            {!lines && state && basicFloor && vda !== '' && annual > 0 && <p role="status" className="text-sm text-error">The calculator could not fit the wage floors and benefits into this CTC. Check the inputs with payroll.</p>}
            {lines && totals && <>
                <SalaryTotals lines={lines} />
                <details open className="rounded-xl border border-border px-3 py-2">
                    <summary className="cursor-pointer list-none text-sm font-medium">Review and edit breakdown <ChevronDown className="inline size-4" aria-hidden /></summary>
                    {([['Monthly earnings', CTC_ROWS.earnings], ['Monthly deductions', CTC_ROWS.deductions], ['Annual employer costs', CTC_ROWS.benefits]] as const).map(([label, rows]) =>
                        <fieldset key={label} className="mt-3 grid gap-2 text-sm sm:grid-cols-2"><legend className="font-medium">{label}</legend>
                            {rows.map(key => <label key={key}><span className={LABEL}>{key} (₹)</span>
                                <input className={INPUT} type="number" min={0} max={1_000_000_000} step="0.01" value={lines[key] ?? 0} readOnly={key === 'Annual CTC rounding adjustment'}
                                    onChange={e => onChange({ ...draft, reviewed: false, lines: { ...lines, [key]: numeric(e.target.value) } })} />
                            </label>)}
                        </fieldset>)}
                    <p className="mt-3 text-xs text-text-secondary">Professional tax and employee welfare fund use monthly averages. Actual deductions can vary by pay period.</p>
                    {draft.lines && <div className="mt-2 flex flex-wrap gap-2">
                        <button type="button" className={BTN_GHOST} onClick={() => assumptions({})}>Reset to calculated values</button>
                        {Math.abs(annual - totals.annual) > 0.05 && <button type="button" className={BTN_GHOST}
                            disabled={!balanced} onClick={() => onChange({ ...draft, reviewed: false, lines: balanced })}>Balance personal allowance</button>}
                    </div>}
                </details>
                {!preview && <div className="space-y-2 text-sm">
                    {issue && basicFloor && <p role="status" className="text-error">{issue}</p>}
                    <label className="flex items-start gap-2"><input type="checkbox" className="mt-1" checked={draft.reviewed}
                        disabled={!!issue || !state || !skill || !basicFloor || vda === ''} onChange={e => onChange({ ...draft, reviewed: e.target.checked })} />
                        I checked the work site, wage category and payroll deductions and benefits for this breakdown.</label>
                </div>}
            </>}
        </div>
    </section>;
}
