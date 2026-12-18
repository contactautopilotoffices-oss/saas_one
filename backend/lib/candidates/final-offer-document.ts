import { z } from 'zod';
import { CTC_ROWS, CTC_BONUSES, ctcSnapshot, ctcTotals } from './ctc-calculator';

export const letterFields = {
    address: 'Letterhead address', date: 'Letter date', title: 'Letter heading', body: 'Letter text',
    companySign: 'Company sign-off', accepted: 'Acknowledgment heading', designation: 'Signatory designation',
    signLine: 'Candidate signature line', employeeLine: 'Employee name line', dateLine: 'Acknowledgment date line',
    annexure: 'Annexure heading', table: 'Salary table (component | monthly INR | annual INR)',
    note: 'Annexure note',
};
export const imageFields = { logo: 'Letterhead logo', pin: 'Address icon', skyline: 'Footer artwork', signature: 'Authorized signature' };
export type LetterDocument = Record<keyof typeof letterFields | keyof typeof imageFields, string>;
const image = z.string().max(400000).regex(/^(?:data:image\/(?:png|jpeg);base64,[A-Za-z0-9+/]+={0,2})?$/);
export const documentSchema = z.object({
    ...Object.fromEntries(Object.keys(letterFields).map(k => [k, z.string().max(16000)])),
    ...Object.fromEntries(Object.keys(imageFields).map(k => [k, image])),
}).transform(value => value as LetterDocument);

export const letterTemplate: LetterDocument = {
    logo: '', pin: '', skyline: '', signature: '',
    address: 'Parsvatech Workspaces Pvt Ltd\n1st floor, D-Wing, Mafatlal Chambers\nNM Joshi Marg, opp. BDD Chawl,\nLower Parel East, Mumbai-400013',
    date: '{{date}}', title: 'OFFER LETTER',
    body: `**Dear {{candidate_name}},**

**Congratulations!**

We are delighted to offer you the position of **{{role}}** at Parsvatech Workspaces Pvt. Ltd. in our {{location}} branch. Your application and interviews have impressed us, and we believe that your skills and experience will be valuable assets to our organization.

You are requested to report to the office on **{{joining_date}}** at {{location}} office.

You will be required to work six days a week, with one weekly off. A minimum of 9 working hours per day is mandatory and you will be assigned rotational shifts as per business requirements.

Your CTC for this position is **INR {{ctc}}** /- per Annum. Below is the detailed annexure for your reference.

Your probation period is of **6** months, during which the notice period will be **30 days**

**This offer is contingent upon the successful completion of your background verification (BGV). Your appointment letter will be issued once all required documents are submitted and you have formally joined Parsvatech Workspaces Pvt. Ltd.**

You are requested to share the scanned copy of the below mentioned documents on or before your date of joining.

1. 2 passport sized photographs
2. Educational certificates
3. Experience / Relieving letter of your previous employer
4. Last 3 months’ salary Slips of your previous employer
5. Bank Statement of 6 Months
6. Appointment letter issued from your previous employer
7. ID proof (Pan Card) & Residence Proof (Aadhar Card)
8. Cancelled Check / First Page of Passbook

We eagerly anticipate your contribution to Parsvatech Workspaces Pvt. Ltd. and are excited to welcome you to our team.`,
    companySign: 'For Parsvatech Workspaces Pvt. Ltd.', designation: 'Director', accepted: 'Accepted & Acknowledged by,',
    signLine: 'Signature:     ______________', employeeLine: 'Employee Name:', dateLine: 'Date:       _______________',
    annexure: 'Annexure', note: '*You will be eligible for Medical Insurance benefits upon completion of 3 months of employment.',
    table: 'Components in Salary | Per Month (INR) | Per Annum (INR)\n{{salary_rows}}',
};

const amount = (n: number) => n.toLocaleString('en-IN', { maximumFractionDigits: 2 });
export function salaryRows(lines: Record<string, number>, annual: number, groups?: { earnings: string[]; deductions: string[]; benefits: string[] }) {
    const rows: string[] = [];
    function annualRow(label: string, value?: number) {
        rows.push([label, value ? amount(value / 12) : '-', value ? amount(value) : '-'].join(' | '));
    }
    if (ctcSnapshot(lines)) {
        const totals = ctcTotals(lines);
        for (const [i, key] of CTC_ROWS.earnings.entries()) {
            if (key === 'Statutory bonus' && !lines[key]) continue;
            annualRow(['Basic Salary','Variable Dearness Allowance','House Rent Allowance','Leave Travel Allowance','Statutory Bonus','Personal Allowance'][i], (lines[key] || 0) * 12);
        }
        annualRow('Gross Salary', totals.gross * 12);
        const tax = (lines['Professional tax'] || 0) + (lines['Professional tax (monthly average)'] || 0);
        annualRow('Deductions from Employees Salary', (totals.deductions - tax) * 12);
        annualRow('Professional Tax', tax * 12);
        annualRow('Total Deductions', totals.deductions * 12);
        annualRow('Net Salary', totals.net * 12);
        annualRow('Group Mediclaim (Employer)', lines['Medical insurance']);
        annualRow('Total Employer Contributions', totals.benefits - (lines['Medical insurance'] || 0));
        const fixed = totals.gross * 12 + totals.benefits;
        annualRow('BASE / FIXED CTC', fixed);
        annualRow('VARIABLE PAY');
        annualRow('Joining Bonus', lines[CTC_BONUSES.joiningBonus]);
        annualRow('Performance Based Incentive (PBI)', lines[CTC_BONUSES.performanceBonus]);
        annualRow('Retention Bonus');
        annualRow('Total Variable Pay', totals.annual - fixed);
    } else if (groups && Object.keys(lines).length) {
        for (const [label, value] of Object.entries(lines)) {
            if (groups.earnings.includes(label) || groups.deductions.includes(label)) annualRow(label, value * 12);
            else if (groups.benefits.includes(label)) annualRow(label, value);
            else rows.push(`${label} (recorded: ${amount(value)}) | {{monthly_amount}} | {{annual_amount}}`);
        }
    } else {
        rows.push('{{salary_component}} | {{monthly_amount}} | {{annual_amount}}');
    }
    annualRow('GRAND TOTAL CTC', annual);
    return rows.join('\n');
}
export function fillLetter(template: LetterDocument, values: Record<string, string>) {
    const result = { ...template };
    for (const key of Object.keys(letterFields) as (keyof typeof letterFields)[]) {
        result[key] = result[key].replace(/\{\{(\w+)\}\}/g, (original, name: string) => values[name] || original);
    }
    return result;
}
