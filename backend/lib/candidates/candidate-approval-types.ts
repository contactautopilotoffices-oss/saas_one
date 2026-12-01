import type { OfferStatus } from './types';

export const APPROVAL_FIELDS = {
  candidateName: 'Candidate name', profile: 'Candidate profile', department: 'Department', location: 'Location',
  previousSalary: 'Previous in-hand salary (₹ / month)', proposedSalary: 'Proposed in-hand salary (₹ / month)',
  previousCtc: 'Previous CTC (₹ / year)', proposedCtc: 'Proposed CTC (₹ / year)',
  budgetMin: 'Budget minimum (₹ / year)', budgetMax: 'Budget maximum (₹ / year)', joiningDate: 'Joining date',
  vendorFee: 'Vendor or consulting fee (₹)', hiringType: 'Hiring type', replacement: 'Replacement details', remarks: 'Remarks',
} as const;

export type ApprovalDetails = Record<keyof typeof APPROVAL_FIELDS, string>;
export type ApprovalTarget = 'raiser' | 'hr' | 'tech';
export const APPROVAL_TARGETS: Record<ApprovalTarget, string> = { raiser: 'Requisition raiser', hr: 'HR team', tech: 'Tech team' };
export type ApprovalDecision = 'approved' | 'rejected' | 'changes';
export type SalaryResponse = 'agreed' | 'changes';
export type DeliveryChannels = { email: boolean; whatsapp: boolean };

export interface ApprovalPacket {
  id: string;
  state: 'pending' | ApprovalDecision;
  reviewer: string | null;
  reviewReason: string | null;
  reviewedAt: string | null;
  details: ApprovalDetails;
  meetingUrl: string | null;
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
  raiser: string | null;
  packet: ApprovalPacket | null;
  responses: { id: string; message: string; reason: string | null; byName: string | null; at: string }[];
  defaults: Partial<ApprovalDetails>;
  loi: { status: OfferStatus; reason: string | null } | null;
  offerLetter: { offerId: string; fileName: string | null; emailState: 'pending' | 'sent' | 'unknown' | null; emailedAt: string | null } | null;
}

export const salaryHike = (previous: string, proposed: string) => Number(previous) > 0 && Number(proposed) > 0
  ? (Number(proposed) / Number(previous) - 1) * 100 : null;
