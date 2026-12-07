import { z } from 'zod';

export const sections = ['Role', 'Requirements', 'Job description', 'Why this role'] as const;
const labels = {
  department: 'Department',
  roleTitle: 'Role title',
  location: 'City',
  property: 'Property',
  positions: 'Number of positions',
  requestType: 'Replacement or new',
  replacingName: 'Employee being replaced',
  reportingManager: 'New hire’s reporting manager',
  budgetMin: 'Minimum budget',
  budgetMax: 'Maximum budget',
  requiredSkills: 'Required skills',
  goodToHaveSkills: 'Good-to-have skills',
  experience: 'Experience (years)',
  qualification: 'Qualification',
  industry: 'Industry experience',
  targetJoiningDate: 'Target joining date',
  jd: 'Job description',
  justification: 'Business justification',
  requestedInPlan: 'Headcount plan',
  internalMobility: 'Internal mobility',
  nominees: 'Internal nominees',
} as const;
export type FieldKey = keyof typeof labels;
export const sectionKeys: FieldKey[][] = [
  [
    'department',
    'roleTitle',
    'location',
    'property',
    'positions',
    'requestType',
    'replacingName',
    'reportingManager',
  ],
  [
    'budgetMin',
    'budgetMax',
    'requiredSkills',
    'goodToHaveSkills',
    'experience',
    'qualification',
    'industry',
    'targetJoiningDate',
  ],
  ['jd'],
  ['justification', 'requestedInPlan', 'internalMobility', 'nominees'],
];
export const fixed = new Set<FieldKey>(['department', 'roleTitle', 'budgetMax', 'requestedInPlan']);
export const catalogs = {
  qualification: [
    'Any Graduate',
    'Any Postgraduate',
    'Diploma',
    'B.Arch',
    'B.A',
    'B.Com',
    'B.Sc',
    'B.Tech/B.E.',
    'BBA/BMS',
    'BCA',
    'B.Ed',
    'B.Des.',
    'B.Pharma',
    'BDS',
    'BFA',
    'BHM',
    'LLB',
    'MBBS',
    'M.A',
    'M.Arch',
    'M.Com',
    'M.Sc',
    'M.Tech',
    'MBA/PGDM',
    'MCA',
    'M.Des.',
    'M.Ed',
    'M.Pharma',
    'LLM',
    'PG Diploma',
    'CA',
    'CS',
    'Ph.D/Doctorate',
  ],
  industry: [
    'Architecture / Interior Design',
    'Engineering & Construction',
    'Real Estate',
    'Facility Management Services',
    'Retail',
    'FMCG',
    'IT Services & Consulting',
    'Banking',
    'Hotels & Restaurants',
    'Building Material',
    'Electrical Equipment',
    'Electronics Manufacturing',
    'Education / Training',
    'Financial Services',
    'Insurance',
    'Industrial Automation',
    'Industrial Equipment / Machinery',
    'Medical Services / Hospital',
    'Recruitment / Staffing',
    'Accounting / Auditing',
    'Logistics & Supply Chain',
    'Power',
    'Water Treatment / Waste Management',
  ],
};
export type Catalog = keyof typeof catalogs;
export const defaultFields = sectionKeys
  .flat()
  .map((key) => ({ key, label: labels[key] as string, visible: true, required: key !== 'goodToHaveSkills' }));
export const defaultForm = { fields: defaultFields, ...catalogs };
export type FormSettings = typeof defaultForm;

export function pastedOptions(text: string, existing: string[] = []) {
  const known = new Set(existing.map((s) => s.trim().toLowerCase()));
  const added: string[] = [],
    duplicates: string[] = [];
  for (const value of text
    .split(/[\n\t]/)
    .map((s) => s.trim())
    .filter(Boolean)) {
    const key = value.toLowerCase();
    if (known.has(key)) duplicates.push(value);
    else {
      known.add(key);
      added.push(value);
    }
  }
  return { added, duplicates };
}
const values = z
  .array(z.string().trim().min(1).max(120))
  .min(1)
  .max(1500)
  .refine(
    (list) => new Set(list.map((s) => s.toLowerCase())).size === list.length,
    'Each option must be unique.',
  );
export const settingsSchema = z
  .object({
    fields: z
      .array(
        z.object({
          key: z.enum(Object.keys(labels) as [FieldKey, ...FieldKey[]]),
          label: z.string().trim().min(1).max(80),
          visible: z.boolean(),
          required: z.boolean(),
        }),
      )
      .length(defaultFields.length),
    qualification: values,
    industry: values,
  })
  .refine(
    (s) =>
      new Set(s.fields.map((f) => f.key)).size === defaultFields.length &&
      s.fields.every((f) => !fixed.has(f.key) || (f.visible && f.required)),
    'Keep all fields and the required approval inputs.',
  );

export interface Choice {
  id: string;
  name: string;
}
export interface Site extends Choice {
  city: string;
}
export interface FormContext {
  settings: FormSettings;
  sites: Site[];
  managers: Choice[];
  nominees: Choice[];
}
export interface RequestDetails {
  property: Choice | null;
  manager: Choice | null;
  industry: string | null;
  industries?: string[];
  qualifications?: string[];
  nominees: Choice[];
}
export const emptyDetails: RequestDetails = { property: null, manager: null, industry: null, nominees: [] };

export function applicable(key: FieldKey, values: Partial<Record<FieldKey, unknown>>, automatic: boolean) {
  if (key === 'requestedInPlan') return !automatic;
  if (key === 'replacingName') return values.requestType === 'replacement';
  if (key === 'nominees') return values.internalMobility === true;
  return true;
}
export function missingFields(
  settings: FormSettings,
  values: Partial<Record<FieldKey, unknown>>,
  automatic: boolean,
) {
  const enabled = new Set(settings.fields.filter((f) => f.visible).map((f) => f.key));
  return settings.fields
    .filter((f) => {
      if (!f.visible || !f.required || !applicable(f.key, values, automatic)) return false;
      if (f.key === 'nominees' && !enabled.has('internalMobility')) return false;
      if (f.key === 'property' && !enabled.has('location')) return false;
      if (f.key === 'replacingName' && !enabled.has('requestType')) return false;
      const value = values[f.key];
      return (
        value == null ||
        (typeof value === 'string' && !value.trim()) ||
        (Array.isArray(value) && !value.length)
      );
    })
    .map((f) => f.label);
}

export type DirectoryPerson = Choice & {
  user_id: string | null;
  department: string | null;
  manager_id: string | null;
};
export function directoryChoices(people: DirectoryPerson[], user: string, department: string | null) {
  const reports = new Map<string, string[]>();
  for (const p of people)
    if (p.manager_id) {
      const list = reports.get(p.manager_id) ?? [];
      list.push(p.id);
      reports.set(p.manager_id, list);
    }
  const stack = people.filter((p) => p.user_id === user).map((p) => p.id);
  const team = new Set<string>();
  while (stack.length) {
    const id = stack.pop()!;
    if (team.has(id)) continue;
    team.add(id);
    for (const child of reports.get(id) ?? []) stack.push(child);
  }
  const choice = ({ id, name }: Choice) => ({ id, name });
  return {
    managers: people.filter((p) => team.has(p.id)).map(choice),
    nominees: people
      .filter((p) => department && p.department?.trim().toLowerCase() === department.trim().toLowerCase())
      .map(choice),
  };
}
