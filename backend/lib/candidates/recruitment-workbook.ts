import ExcelJS from "exceljs";
import type { MonthlyRecruitmentPack } from "./types";

export async function recruitmentWorkbook(pack: MonthlyRecruitmentPack): Promise<Uint8Array<ArrayBuffer>> {
  const { metrics: m, openRoles, hires, funnel } = pack.report;
  const workbook = new ExcelJS.Workbook();
  const sheet = (title: string, headings: string[], rows: (string | number | null)[][]) => {
    const page = workbook.addWorksheet(title, { views: [{ state: "frozen", ySplit: 1 }] });
    page.columns = headings.map(header => ({ header, width: Math.max(20, header.length + 2) }));
    page.addRows(rows);
    page.getRow(1).font = { bold: true };
    page.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: headings.length } };
  };
  sheet("Summary", ["Measure", "Value"], [
    ["Reporting month", pack.month], ["Reviewed at", pack.reviewedAt], ["Open roles", openRoles.length],
    ["Joined", hires.reduce((n, row) => n + row.joined, 0)], ["Time to fill (days)", m.timeToFill.days],
    ["Time to hire (days)", m.timeToHire.days], ["Database reuse (%)", m.databaseReuse.ratePct],
    ["Feedback turnaround (days)", m.feedbackTurnaround.days],
  ]);
  sheet("Open roles", ["Role", "Department", "Location", "Recruiter", "Working days open", "Target days", "Active candidates"],
    openRoles.map(r => [r.role, r.department, r.location, r.recruiter, r.workingDaysOpen, r.targetDays, r.candidates]));
  sheet("Hires", ["Role", "Department", "Source", "Joined"], hires.map(r => [r.role, r.department, r.source, r.joined]));
  sheet("Funnel", ["Stage", "Reached", "Advanced", "Rejected"], funnel.map(r => [r.column, r.reached, r.advanced, r.rejected]));
  sheet("Sources", ["Source", "Sourced", "Shortlisted", "Interviewed", "Joined"],
    m.sourceEffectiveness.map(r => [r.source, r.sourced, r.shortlisted, r.interviewed, r.joined]));
  sheet("Offer outcomes", ["Measure", "Value"], [
    ["Released", m.offerAcceptance.released], ["Accepted", m.offerAcceptance.accepted], ["Declined", m.offerAcceptance.declined], ["Waiting", m.offerAcceptance.waiting],
    ["Acceptance rate (%)", m.offerAcceptance.ratePct], ["Accepted offers active in month", m.offerDrop.accepted], ["Dropped", m.offerDrop.dropped], ["Drop rate (%)", m.offerDrop.ratePct],
    ...m.offerDrop.reasons.map(r => [r.reason, r.count]),
  ]);
  sheet("Time to fill", ["Role", "Department", "Recruiter", "Average days", "Offers"], m.timeToFillBreakdown.map(r => [r.role, r.department, r.recruiter, r.days, r.offers]));
  sheet("Time to hire", ["Role", "Source", "Average days", "Offers"], m.timeToHireBreakdown.map(r => [r.role, r.source, r.days, r.offers]));
  sheet("Feedback", ["Panel member", "Average days", "Scorecards"], m.feedbackTurnaround.byPanel.map(r => [r.panel, r.days, r.scorecards]));
  sheet("Approvals", ["Approver", "Type", "Average hours", "Count"], m.approvalByApprover.map(r => [r.approver, r.kind, r.hours, r.count]));
  sheet("Rejection reasons", ["Stage", "Reason", "Count"], m.rejectionReasons.map(r => [r.stage ?? null, r.reason, r.count]));
  return new Uint8Array(await workbook.xlsx.writeBuffer());
}
