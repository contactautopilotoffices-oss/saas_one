/**
 * Which CV to keep when a second CV comes in for someone already on file (owner 2026-12-17, the duplicate review
 * redesign). Worked out in code from what both files already say (the contacts read from the text and, when the model
 * has read them, the details), so it costs no AI call. It is a suggestion: HR still picks.
 */
import type { DuplicateCompare } from "./types";

/** What one CV says, as the comparison needs it. */
export interface CvSide {
  readable: boolean;
  phones: string[];
  emails: string[];
  /** The file's date on the laptop (downloaded), else when it was uploaded. ISO, or null. */
  fileDate: string | null;
  designation: string | null;
  company: string | null;
  experienceMonths: number | null;
  /** How many employers the CV lists; null when the details were not read. */
  jobs: number | null;
}

const digits = (p: string) => p.replace(/\D/g, "").slice(-10);
const years = (m: number | null) => (m === null ? "-" : `${Math.round((m / 12) * 10) / 10} yrs`);
const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }) : "-");
const role = (s: CvSide) => [s.designation, s.company].filter(Boolean).join(" @ ") || "-";
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

/** Both have one and they share none. */
function changedSet(a: string[], b: string[], norm: (x: string) => string): boolean {
  const x = new Set(a.map(norm).filter(Boolean));
  const y = b.map(norm).filter(Boolean);
  return x.size > 0 && y.length > 0 && !y.some((v) => x.has(v));
}

export function compareCvs(old: CvSide, now: CvSide): DuplicateCompare {
  const phoneChanged = changedSet(old.phones, now.phones, digits);
  const emailChanged = changedSet(old.emails, now.emails, (e) => e.trim().toLowerCase());
  const facts: DuplicateCompare["facts"] = [
    { label: "Current role", old: role(old), new: role(now), changed: role(old) !== role(now) },
    { label: "Experience", old: years(old.experienceMonths), new: years(now.experienceMonths), changed: old.experienceMonths !== now.experienceMonths },
    { label: "Jobs listed", old: old.jobs === null ? "-" : String(old.jobs), new: now.jobs === null ? "-" : String(now.jobs), changed: old.jobs !== now.jobs },
    { label: "Phone", old: old.phones[0] ?? "-", new: now.phones[0] ?? "-", changed: phoneChanged },
    { label: "Email", old: old.emails[0] ?? "-", new: now.emails[0] ?? "-", changed: emailChanged },
    { label: "File date", old: day(old.fileDate), new: day(now.fileDate), changed: day(old.fileDate) !== day(now.fileDate) },
    { label: "Text readable", old: old.readable ? "Yes" : "No", new: now.readable ? "Yes" : "No", changed: old.readable !== now.readable },
  ];
  const done = (suggestion: DuplicateCompare["suggestion"], reason: string, summary: string): DuplicateCompare => ({ suggestion, reason, summary, facts });

  if (!now.readable && old.readable) return done("old", "The new file's text could not be read, so it can't be searched. The CV on file can.", "New file can't be read");
  if (now.readable && !old.readable) return done("new", "The CV on file could not be read; the new one can, so it can be searched.", "Old file can't be read");
  if (phoneChanged || emailChanged) {
    const what = phoneChanged && emailChanged ? "phone number and email" : phoneChanged ? "phone number" : "email";
    return done("check", `The ${what} changed. Check which one is right before you choose.`, `Different ${what}`);
  }

  const notes: string[] = [];
  let better = 0;
  let worse = 0;
  if (old.jobs !== null && now.jobs !== null && old.jobs !== now.jobs) {
    const d = now.jobs - old.jobs;
    notes.push(d > 0 ? `adds ${plural(d, "job")}` : `${plural(-d, "job")} fewer`);
    if (d > 0) better++; else worse++;
  }
  if (old.experienceMonths !== null && now.experienceMonths !== null && Math.abs(now.experienceMonths - old.experienceMonths) >= 3) {
    const d = now.experienceMonths - old.experienceMonths;
    notes.push(`${d > 0 ? "+" : "-"}${years(Math.abs(d))} experience`);
    if (d > 0) better++; else worse++;
  }
  if (role(old) !== role(now) && role(now) !== "-") notes.push("new role");
  const newer = old.fileDate && now.fileDate ? (now.fileDate > old.fileDate ? 1 : now.fileDate < old.fileDate ? -1 : 0) : 0;

  if (worse > better) return done("old", `The new file has less in it (${notes.join(", ")}). It may be an older version.`, notes.join(" · "));
  if (better > 0 || (notes.includes("new role") && newer >= 0)) return done("new", `The new file is more up to date: it ${notes.join(", ")}.`, notes.join(" · "));
  if (newer < 0) return done("check", "The new file is an older download than the CV on file. Check before you replace it.", "New file is an older download");
  if (newer > 0) return done("new", "The new file is a newer download and says nothing less than the one on file.", "Newer file · nothing missing");
  return done("new", "Both say much the same; the newer upload is suggested.", "Much the same");
}
