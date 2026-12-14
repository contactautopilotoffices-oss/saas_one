/** Candidate-facing designation for the position being filled. */
export function positionDesignation(position: { title?: string | null; designation?: string | null; department?: string | null } | null | undefined) {
    const title = position?.designation?.trim() || position?.title?.trim();
    if (!title) return null;
    const department = position?.department?.trim();
    const words = (text: string) => ' ' + text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim() + ' ';
    return !department || words(title).includes(words(department)) ? title : title + ' - ' + department;
}
