export const SHEET_FIELDS = {
  formAccountEmail:'Form account email',applicationTimestamp:'Application timestamp',educationQualification:'Education qualification',jobChangeReason:'Reason for job change',workSchedule:'Work schedule availability',profileLinks:'LinkedIn / portfolio links',resumeLinks:'Resume links',preferredLocations:'Preferred locations',otherPosition:'Other role specified',declaration:'Original form declaration',
  fullName:'Full name',email:'Email',phone:'Primary phone',alternatePhone:'Alternate phone',dateOfBirth:'Date of birth',
  currentOrganization:'Current employer',currentDesignation:'Current designation',location:'City',state:'State',willingToRelocate:'Willing to relocate',
  totalExp:'Total experience',role:'Role',candidateSource:'Source',sourcingDate:'Sourcing date',relevantExp:'Relevant experience',notice:'Notice period',
  currentInhand:'Current take-home pay (₹ / month)',expectedInhand:'Expected take-home pay (₹ / month)',
  currentAnnualCtc:'Current CTC (₹ / year)',expectedAnnualCtc:'Expected CTC (₹ / year)',certifications:'Certifications',lastWorkingDay:'Last working day',remark:'Remark',legacyNotes:'Legacy notes',
} as const;
export type SheetField = keyof typeof SHEET_FIELDS;
export type SheetMapping = Record<string,SheetField|null>;
/**
 * Owner 2026-12-15: one column holding two facts ("CBRE / Facility Manager", "45000 / 55000"). Each cell is cut at
 * the first separator; the left part goes to the first field and the right part to the second (null: kept as a detail).
 */
export type SheetSplit = {separator:string;fields:[SheetField|null,SheetField|null]};
export type SheetSplits = Record<string,SheetSplit>;
