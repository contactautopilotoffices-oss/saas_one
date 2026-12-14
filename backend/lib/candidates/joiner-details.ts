import { z } from "zod";

/**
 * Personal details the candidate gives when accepting the letter of intent. These are the FRD section 2.3 handoff
 * fields only the candidate can supply. The page asks only for the ones Recruitment does not already hold, so the
 * MH2 handoff can open the onboarding case without HR typing them in. Company-side fields (grade, manager, site)
 * stay with HR.
 */
export const JOINER_GENDERS = ["Female", "Male", "Other", "Prefer not to say"] as const;

/** Asked for in this order. `currentAddress` also offers the optional permanent address. */
export const JOINER_FIELDS = ["dateOfBirth", "gender", "phone", "currentAddress", "noticePeriodDays"] as const;
export type JoinerField = (typeof JOINER_FIELDS)[number];

const isoDate = /^\d{4}-\d{2}-\d{2}$/;

/** Age in whole years on `today` (both YYYY-MM-DD). */
function ageOn(dob: string, today: string): number {
  const [y, m, d] = dob.split("-").map(Number), [ty, tm, td] = today.split("-").map(Number);
  return ty - y - (tm < m || (tm === m && td < d) ? 1 : 0);
}

const validDate = (s: string) => {
  const t = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(+t) && t.toISOString().slice(0, 10) === s;
};

/** Digits of a phone number, as the MH2 handoff counts them (7 to 15). */
export const phoneDigits = (s: string | null | undefined) => (s ?? "").replace(/\D/g, "");

const fields = {
  dateOfBirth: z.string({ error: "Enter your date of birth." }).trim()
    .refine((s) => isoDate.test(s) && validDate(s), "Enter your date of birth.")
    .refine((s) => { const age = ageOn(s, new Date().toISOString().slice(0, 10)); return age >= 14 && age <= 100; }, "Check your date of birth."),
  gender: z.enum(JOINER_GENDERS, { message: "Choose your gender." }),
  phone: z.string({ error: "Enter your mobile number." }).trim()
    .refine((s) => /^[+\d][\d\s-]*$/.test(s) && phoneDigits(s).length >= 10 && phoneDigits(s).length <= 15, "Enter a valid mobile number."),
  currentAddress: z.string({ error: "Enter your full current address." }).trim()
    .min(10, "Enter your full current address.").max(500, "Keep the current address under 500 characters."),
  noticePeriodDays: z.coerce.number({ error: "Enter your notice period in days." })
    .int("Enter your notice period in whole days.").min(0, "Enter your notice period in days.").max(365, "Check your notice period."),
} satisfies Record<JoinerField, z.ZodType>;

/** Validates only the fields this offer needs; anything else the page sent is dropped. */
export function joinerSchema(needs: readonly JoinerField[]) {
  const shape: Record<string, z.ZodType> = {};
  for (const f of needs) shape[f] = fields[f];
  if (needs.includes("currentAddress")) {
    shape.permanentAddress = z.string().trim().max(500, "Keep the permanent address under 500 characters.").optional()
      .transform((s) => (s ? s : undefined));
  }
  return z.object(shape);
}

export type JoinerDetails = Partial<Record<JoinerField | "permanentAddress", string | number>>;
