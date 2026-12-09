import type { OfferStatus } from './types';
import { CTC_BONUSES, type CtcBreakup, type CtcInputs, type CtcScenario, type CtcSkill } from './ctc-calculator';

export const APPROVAL_FIELDS = {
  candidateName: 'Candidate name', profile: 'Candidate profile', department: 'Department', location: 'Location',
  previousSalary: 'Previous in-hand salary (₹ / month)', proposedSalary: 'Proposed in-hand salary (₹ / month)',
  previousCtc: 'Previous CTC (₹ / year)', proposedCtc: 'Proposed CTC (₹ / year)',
  budgetMin: 'Budget minimum (₹ / year)', budgetMax: 'Budget maximum (₹ / year)', joiningDate: 'Joining date',
  vendorFee: 'Vendor or consulting fee (₹)', hiringType: 'Hiring type', replacement: 'Replacement details', remarks: 'Remarks',
} as const;

export const APPROVAL_FORM_LABELS = {
  serialNumber: 'Sr No', candidateName: 'Candidate Name', profile: 'Profile', department: 'Department', location: 'Location',
  previousSalary: 'Last Net Monthly', joiningCtcMonthly: 'Joining CTC Monthly', joiningGrossMonthly: 'Joining Gross Monthly',
  proposedSalary: 'Joining Net Monthly', joiningDate: 'Joining Date', percentageHike: 'Percentage Hike',
  consultantFees: 'Consultant Fees', billingAmount: 'Billing Amount', reportingTo: 'Reporting To',
  hiringType: 'Internal/External', status: 'Status', reason: 'Reason', positionType: 'New Position/Replacement',
  replacedBy: 'Replaced By', replacementOf: 'Replacement Of',
} as const;
export type ApprovalFormKey = keyof typeof APPROVAL_FORM_LABELS;
export type ApprovalFormField = { key: ApprovalFormKey; label: string; visible: boolean; required: boolean };
export const DEFAULT_APPROVAL_FORM: ApprovalFormField[] = (Object.keys(APPROVAL_FORM_LABELS) as ApprovalFormKey[]).map(key => ({
  key, label: APPROVAL_FORM_LABELS[key], visible: true, required: ['candidateName', 'profile', 'joiningCtcMonthly'].includes(key),
}));
export const APPROVAL_MONEY_FIELDS = ['previousSalary', 'proposedSalary', 'previousCtc', 'proposedCtc', 'budgetMin', 'budgetMax', 'vendorFee',
  'joiningCtcMonthly', 'joiningGrossMonthly', 'billingAmount', ...Object.keys(CTC_BONUSES)];
export const APPROVAL_PERCENT_FIELDS = ['percentageHike', 'consultantFees'];
// hodNote (owner 2026-12-09): HR's note shown at the top of the HOD's approval page.
export type ApprovalDetails = Record<keyof typeof APPROVAL_FIELDS, string> & Partial<Record<ApprovalFormKey | keyof typeof CTC_BONUSES | 'hodNote', string>>;
export type ApprovalDecision = 'approved' | 'rejected' | 'changes';
export type SalaryResponse = 'agreed' | 'changes';
export type DeliveryChannels = { email: boolean; whatsapp: boolean };
export type ApprovalCompensation = { scenario: CtcScenario; inputs: CtcInputs; skill: CtcSkill; lines: CtcBreakup };
export type SalaryCtcDraft = ApprovalCompensation & { id: string; savedAt: string };

export function canPrepareLoi(stage: string, state?: ApprovalPacket['state']): boolean {
  return (stage === 'salary_completed' && (state === 'draft' || state === 'approved'))
    || (stage === 'approval_granted' && state === 'approved');
}

export interface ApprovalPacket {
  id: string;
  /** draft: a salary calculation saved before any approval request (owner 2026-12-08: salary and LOI come first). */
  state: 'draft' | 'pending' | ApprovalDecision;
  reviewer: string | null;
  reviewReason: string | null;
  reviewedAt: string | null;
  details: ApprovalDetails;
  compensation?: ApprovalCompensation | null;
  salaryDraft?: SalaryCtcDraft | null;
  meetingUrl: string | null;
  meetingAt: string | null;
  breakup: Record<string, number> | null;
  salaryResponse: SalaryResponse | null;
  salaryReason: string | null;
  salaryRespondedAt: string | null;
}

export interface ApprovalPosition {
  memberId: string;
  positionId: string;
  title: string;
  stage: string;
  stageName: string;
  hod: string | null;
  requiresResend: boolean;
  packet: ApprovalPacket | null;
  responses: { id: string; message: string; reason: string | null; byName: string | null; at: string }[];
  defaults: Partial<ApprovalDetails>;
  loi: { status: OfferStatus; reason: string | null } | null;
  offerLetter: { offerId: string; fileName: string | null; emailState: 'pending' | 'sent' | 'unknown' | null; emailedAt: string | null } | null;
}

export const salaryHike = (previous: string, proposed: string) => Number(previous) > 0 && Number(proposed) > 0
  ? (Number(proposed) / Number(previous) - 1) * 100 : null;

export const monthlyCtc = (annual: string) => Number(annual) > 0 ? String(Number((Number(annual) / 12).toFixed(2))) : '';
