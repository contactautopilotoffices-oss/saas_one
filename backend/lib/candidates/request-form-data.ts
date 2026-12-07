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
type Property = { id: string; name: string; city: string | null; address: string | null };
type SiteCity = { property_id: string | null; city: string };

export function requisitionSites(properties: Property[], siteCities: SiteCity[]): Site[] {
  const cityName = (raw: string) => /^bengaluru$/i.test(raw.trim()) ? 'Bangalore' : raw.trim();
  const linked = new Map<string, Set<string>>();
  const cities = new Set<string>();
  for (const site of siteCities) {
    const city = cityName(site.city);
    if (!city) continue;
    cities.add(city);
    if (site.property_id) {
      const choices = linked.get(site.property_id) ?? new Set<string>();
      choices.add(city);
      linked.set(site.property_id, choices);
    }
  }
  for (const p of properties) if (p.city?.trim()) cities.add(cityName(p.city));
  return properties.flatMap(p => {
    if (!p.name) return [];
    let city = p.city?.trim() ? cityName(p.city) : null;
    const options = linked.get(p.id);
    if (!city && options?.size === 1) city = [...options][0];
    if (!city && !options?.size) {
      const words = (' ' + p.name + ' ' + (p.address ?? '') + ' ').toLowerCase()
        .replace(/[\s,./()_-]+/g, ' ').replace(/\bbengaluru\b/g, 'bangalore');
      const matches = [...cities].filter(c => words.includes(' '+c.toLowerCase()+' '));
      // Navi Mumbai includes Mumbai. Keep the most specific complete city name.
      const distinct = matches.filter(c => !matches.some(other => other !== c && other.toLowerCase().endsWith(' '+c.toLowerCase())));
      if (distinct.length === 1) city = distinct[0];
    }
    return city ? [{ id:p.id, name:p.name, city }] : [];
  });
}

export async function loadFormContext(
  db: SupabaseClient,
  org: string,
  user: string,
  department: string | null,
): Promise<FormContext> {
  const [{ settings }, people, properties, siteCities] = await Promise.all([
    readFormSettings(db, org),
    allRows<DirectoryPerson>((a, b) =>
      db.rpc('requisition_form_people', { p_org: org }).order('name').order('id').range(a, b),
    ),
    allRows<Property>((a, b) =>
      db
        .from('properties')
        .select('id,name,city,address')
        .eq('organization_id', org)
        .is('deleted_at', null)
        .or('is_active.is.null,is_active.eq.true')
        .order('name')
        .order('id')
        .range(a, b),
    ),
    allRows<SiteCity>((a,b) => db.from('aop_sites').select('property_id,city').eq('organization_id',org)
      .eq('is_active',true).not('city','is',null).order('id').range(a,b)).catch(error => {
        if (error?.code === '42P01' || error?.code === 'PGRST205') return [];
        throw error;
      }),
  ]);
  return {
    settings,
    sites: requisitionSites(properties, siteCities),
    ...directoryChoices(people, user, department),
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
      ? pick(managerId, ctx.managers, 'manager from your reporting tree')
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
