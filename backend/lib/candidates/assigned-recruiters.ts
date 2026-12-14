export function assignedRecruiters(
  position: { recruiter_ids?: unknown; recruiter_id?: unknown } | null,
): string[] {
  if (Array.isArray(position?.recruiter_ids)) return position.recruiter_ids;
  return typeof position?.recruiter_id === 'string' ? [position.recruiter_id] : [];
}
