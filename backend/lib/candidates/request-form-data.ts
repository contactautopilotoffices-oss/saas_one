import type { SupabaseClient } from '@supabase/supabase-js';
import { allRows } from './paged-rows';
import { CandidateActionError } from './errors';
import {
  defaultForm,
  directoryChoices,
  emptyDetails,
  missingFields,
  settingsSchema,
  type DirectoryPerson,
  type FormContext,
  type RequestDetails,
  type Site,
} from './request-form';

export async function readFormSettings(db: SupabaseClient, org: string) {
  const { data, error } = await db
    .from('organization_settings')
    .select('requisition_form_settings,requisition_form_version')
    .eq('organization_id', org)
    .maybeSingle();
  if (error) throw error;
  return {
    settings: data?.requisition_form_settings
      ? settingsSchema.parse(data.requisition_form_settings)
      : defaultForm,
    version: data?.requisition_form_version ?? 0,
  };
}
type Property = { id: string; name: string; city: string | null };

export function requisitionSites(properties: Property[]): Site[] {
  return properties.flatMap(({ id, name, city }) => {
    const savedCity = city?.trim();
    if (!name || !savedCity) return [];
    return [{ id, name, city: /^bengaluru$/i.test(savedCity) ? 'Bangalore' : savedCity }];
  });
}

/** The active properties that have a city: the Location and Property choices of the requisition form. */
export async function loadRequisitionSites(db: SupabaseClient, org: string): Promise<Site[]> {
  return requisitionSites(
    await allRows<Property>((a, b) =>
      db
        .from('properties')
        .select('id,name,city')
        .eq('organization_id', org)
        .is('deleted_at', null)
        .not('city','is',null)
        .or('is_active.is.null,is_active.eq.true')
        .order('name')
        .order('id')
        .range(a, b),
    ),
  );
}

export async function loadFormContext(
  db: SupabaseClient,
  org: string,
  department: string | null,
): Promise<FormContext> {
  const [{ settings }, people, sites] = await Promise.all([
    readFormSettings(db, org),
    allRows<DirectoryPerson>((a, b) =>
      db.rpc('requisition_form_people', { p_org: org }).select('id,name,department').order('name').order('id').range(a, b),
    ),
    loadRequisitionSites(db, org),
  ]);
  return {
    settings,
    sites,
    ...directoryChoices(people, department),
  };
}
type FormRow = Record<string, unknown>;
export function resolveFormDetails(
  ctx: FormContext,
  row: FormRow,
  input: {
    propertyId?: string | null;
    managerId?: string | null;
    industry?: string | null;
    qualification?: string | null;
    industries?: string[];
    qualifications?: string[];
    nomineeIds?: string[];
  },
  submit: boolean,
  automatic: boolean,
) {
  const old = (row.form_details as RequestDetails | null) ?? emptyDetails;
  const fields = ctx.settings.fields;
  const shown = (key: string) => fields.some((f) => f.key === key && f.visible);
  function pick<T extends { id: string; name: string }>(
    id: string | null | undefined,
    list: T[],
    label: string,
  ) {
    if (!id) return null;
    const match = list.find((x) => x.id === id);
    if (!match) throw new CandidateActionError(400, 'Select a current ' + label + ' from the list.');
    return { id: match.id, name: match.name };
  }
  const propertyId = input.propertyId === undefined ? old.property?.id : input.propertyId;
  const managerId = input.managerId === undefined ? old.manager?.id : input.managerId;
  const selected = (list?: string[], single?: string | null) => list ?? (single ? [single] : []);
  const industries = shown('industry') ? selected(input.industries ?? (input.industry === undefined ? old.industries : undefined),
    input.industry === undefined ? old.industry : input.industry) : [];
  const qualifications = shown('qualification') ? selected(input.qualifications ?? (input.qualification === undefined ? old.qualifications : undefined),
    row.qualification as string | null) : [];
  const industry = industries.join(', ') || null;
  const ids =
    row.internal_mobility === true && shown('nominees') && shown('internalMobility')
      ? (input.nomineeIds ?? old.nominees.map((p) => p.id))
      : [];
  const details: RequestDetails = {
    industry,
    ...(industries.length > 1 && { industries }),
    ...(qualifications.length > 1 && { qualifications }),
    property:
      shown('location') && shown('property')
        ? pick(
            propertyId,
            ctx.sites.filter((p) => p.city === row.location),
            'property in this city',
          )
        : null,
    manager: shown('reportingManager')
      ? pick(managerId, ctx.managers, 'reporting manager in this department')
      : null,
    nominees: [...new Set(ids)].map((id) => pick(id, ctx.nominees, 'nominee in your department')!),
  };
  if (industries.some(v => !ctx.settings.industry.includes(v)))
    throw new CandidateActionError(400, 'Select a current industry.');
  if (submit && shown('location') && row.location && !ctx.sites.some((p) => p.city === row.location))
    throw new CandidateActionError(400, 'Select a current city.');
  if (
    (submit || input.qualifications) && qualifications.some(v => !ctx.settings.qualification.includes(v))
  )
    throw new CandidateActionError(400, 'Select a current qualification.');
  if (submit) {
    const missing = missingFields(
      ctx.settings,
      {
        department: row.department,
        roleTitle: row.role_title,
        location: row.location,
        property: details.property,
        reportingManager: details.manager,
        positions: row.positions,
        requestType: row.request_type,
        replacingName: row.replacing_name,
        budgetMin: row.budget_min_ctc,
        budgetMax: row.budget_max_ctc,
        requiredSkills: row.required_skills,
        goodToHaveSkills: row.good_to_have_skills,
        experience: row.min_experience_years != null && row.max_experience_years != null ? true : null,
        qualification: row.qualification,
        industry,
        targetJoiningDate: row.target_joining_date,
        jd: row.jd_text || row.jd_file_name,
        justification: row.justification,
        requestedInPlan: row.requested_in_plan,
        internalMobility: row.internal_mobility,
        nominees: details.nominees,
      },
      automatic,
    );
    if (missing.length)
      throw new CandidateActionError(400, 'Complete these fields: ' + missing.join(', ') + '.');
  }
  return details;
}
