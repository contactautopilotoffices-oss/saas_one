import type { CandidateTab } from './CandidateDetails';

/**
 * Owner 2026-12-17: a pipeline move the rules refuse opens a popup saying what is still pending and takes HR there,
 * instead of a passing error. This reads the refusal (the browser's own check or the database's message) and names the
 * step and where it is done. Unknown refusals return null and still show as an error.
 */
export type PendingStep = {
    /** The popup's headline, e.g. "Screening call pending". */
    title: string;
    /** The button: open the candidate on this tab, or the position's activity review. */
    go: { kind: 'tab'; tab: CandidateTab; label: string } | { kind: 'activities'; label: string };
};

const approval: PendingStep['go'] = { kind: 'tab', tab: 'approval', label: 'Open Approval & Offer' };

/** Stages only the approval flow moves people into: the browser refuses these before asking the server. */
const APPROVAL_TARGETS = new Set(['approval_granted', 'pending_approval', 'salary_pending', 'salary_completed', 'offer']);

export function pendingStepFor(message: string | null | undefined, targetStage?: string): PendingStep | null {
    const text = (message ?? '').trim();
    if (/screening/i.test(text)) return { title: 'Screening call pending', go: { kind: 'tab', tab: 'calls', label: 'Open Calls' } };
    const activity = /^Complete (.+?) before advancing/i.exec(text);
    if (activity) return { title: `${activity[1]} is not complete yet`, go: { kind: 'activities', label: 'Review activities' } };
    if (/interview|scorecard/i.test(text)) return { title: 'Interview round pending', go: { kind: 'tab', tab: 'interviews', label: 'Open Interviews' } };
    if (/\bLOI\b|approv|reviewer|salary|offer letter/i.test(text)) return { title: 'Approval step pending', go: approval };
    if (!text && targetStage && APPROVAL_TARGETS.has(targetStage)) return { title: 'Approval step pending', go: approval };
    return null;
}
