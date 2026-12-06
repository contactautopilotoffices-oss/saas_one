import { randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { rerank } from './rerank';
import { specFromFilters } from './filters';
import { parseFilters } from './filter-search';
import { CandidateActionError, readRecordColumns, RESUME_COLUMNS, toRecord, type RecordRow } from './records';
import { eligibleCandidateIds } from './candidate-consent';
import { channelEnabled } from './hrms-notifications';
import { loadRecruitmentConfig, openRequisitionPosition } from './requisitions';
import type { Actor } from './actions';

const jobs = 'recruitment_match_jobs',
  matches = 'recruitment_match_candidates';

export async function rankMatchBatch(client: SupabaseClient, requestId?: string, rank = rerank) {
  const lease = randomUUID();
  const claim = await client.rpc('recruitment_claim_matches', { p_lease: lease, p_request: requestId ?? null });
  if (claim.error) throw claim.error;
  const job = claim.data?.[0];
  if (!job) return false;
  if (!job.position_id) {
    try {
      const request = await client
        .from('recruitment_requisitions')
        .select('updated_by,raised_by')
        .eq('organization_id', job.organization_id)
        .eq('id', job.requisition_id)
        .single();
      if (request.error) throw request.error;
      const actor = request.data.updated_by || request.data.raised_by;
      if (!actor) throw new Error('Missing requisition owner');
      await openRequisitionPosition(
        client,
        job.organization_id,
        { id: actor, name: 'Recruitment automation' },
        job.requisition_id,
      );
      return true;
    } catch (e) {
      console.error('[recruitment] position recovery', e);
      const retry = await client
        .from(jobs)
        .update({ last_error: 'Opening the approved position will retry automatically.' })
        .eq('requisition_id', job.requisition_id)
        .eq('lease', lease);
      if (retry.error) throw retry.error;
      return false;
    }
  }
  const results: { id: string; score: number | null }[] = [];
  let issue: string | null = null;
  try {
    const batch = await client
      .from(matches)
      .select('candidate_id,application_id')
      .eq('requisition_id', job.requisition_id)
      .eq('reviewed', false)
      .order('candidate_id')
      .limit(20);
    if (batch.error) throw batch.error;
    if (batch.data.length) {
      const [position, profiles, eligible] = await Promise.all([
        client
          .from('candidate_positions')
          .select('title,jd_text,summary,filters,prefer')
          .eq('organization_id', job.organization_id)
          .eq('id', job.position_id)
          .single(),
        readRecordColumns((columns) =>
          client
            .from('candidate_filter_records')
            .select(columns + ', ' + RESUME_COLUMNS)
            .eq('organization_id', job.organization_id)
            .in(
              'id',
              batch.data.map((r) => r.application_id),
            )
            .eq('sheet_live', true)
            .is('deleted_at', null)
            .eq('blacklisted', false),
        ),
        eligibleCandidateIds(
          client,
          job.organization_id,
          batch.data.map((r) => r.candidate_id),
        ),
      ]);
      if (position.error) throw position.error;
      if (profiles.error) throw profiles.error;
      const records = (profiles.data as unknown as RecordRow[])
        .filter((row) => eligible.has(row.candidate_id))
        .map(toRecord);
      const visible = new Set(records.map((r) => r.id));
      for (const row of batch.data)
        if (!visible.has(row.application_id)) results.push({ id: row.candidate_id, score: null });
      if (records.length) {
        const spec = specFromFilters(parseFilters(position.data.filters), position.data.prefer ?? {});
        const ranked = await rank(
          [position.data.title, position.data.jd_text, position.data.summary].filter(Boolean).join('\n'),
          spec,
          records,
          records.length,
        );
        for (const hit of ranked.results)
          if (hit.matchPercent !== null) results.push({ id: hit.record.candidateId, score: hit.matchPercent });
        if (results.length !== batch.data.length) issue = 'Waiting to retry candidates the AI could not score.';
      }
    }
  } catch (e) {
    console.error('[recruitment] matching batch', e);
    issue = 'Candidate ranking is waiting to retry.';
  }
  const save = await client.rpc('recruitment_finish_match_batch', {
    p_request: job.requisition_id,
    p_lease: lease,
    p_results: results,
    p_error: issue,
  });
  if (save.error) throw save.error;
  return !issue;
}

export async function matchOverview(client: SupabaseClient, org: string, id: string, page: number) {
  const job = await client
    .from(jobs)
    .select('status,campaign_id,last_error')
    .eq('organization_id', org)
    .eq('requisition_id', id)
    .maybeSingle();
  if (job.error) throw job.error;
  if (!job.data) return { job: null, rows: [], total: 0 };
  const list = await client
    .from(matches)
    .select(
      'candidate_id,score,candidates!inner(full_name,organization_id,removed_at,do_not_contact_at,blacklisted_at,merged_into)',
      { count: 'exact' },
    )
    .eq('requisition_id', id)
    .eq('candidates.organization_id', org)
    .is('candidates.removed_at', null)
    .is('candidates.do_not_contact_at', null)
    .is('candidates.blacklisted_at', null)
    .is('candidates.merged_into', null)
    .gte('score', 80)
    .order('score', { ascending: false })
    .order('candidate_id')
    .range(page * 40, page * 40 + 39);
  if (list.error) throw list.error;
  const deliveries = new Map<string, { status: string; reason: string | null }>();
  if (job.data.campaign_id && list.data.length) {
    const sent = await client
      .from('recruitment_outreach_sends')
      .select('candidate_id,status,error,skip_reason')
      .eq('organization_id', org)
      .eq('campaign_id', job.data.campaign_id)
      .in(
        'candidate_id',
        list.data.map((r) => r.candidate_id),
      );
    if (sent.error) throw sent.error;
    for (const r of sent.data) deliveries.set(r.candidate_id, { status: r.status, reason: r.error || r.skip_reason });
  }
  return {
    job: job.data,
    total: list.count ?? 0,
    rows: list.data.map((r) => ({
      id: r.candidate_id,
      name: (Array.isArray(r.candidates) ? r.candidates[0] : r.candidates)?.full_name,
      score: r.score,
      ...deliveries.get(r.candidate_id),
    })),
  };
}

export async function sendRequestMatches(client: SupabaseClient, org: string, id: string, by: Actor) {
  const settings = (await loadRecruitmentConfig(client, org)).outreach;
  if (!channelEnabled(settings, 'campaign_manual', 'whatsapp'))
    throw new CandidateActionError(409, 'WhatsApp outreach is disabled in HR Configs.');
  const template = settings.templates.find(
    (t) => t.channel === 'whatsapp' && t.id === settings.auto.whatsappTemplateId,
  );
  if (!template?.campaign || !template.params?.includes('application_link'))
    throw new CandidateActionError(
      409,
      'Choose a WhatsApp job-opening template with an application link in Outreach settings.',
    );
  const send = await client.rpc('recruitment_send_matches', {
    p_org: org,
    p_request: id,
    p_user: by.id,
    p_name: by.name,
    p_template: template,
  });
  if (send.error)
    throw new CandidateActionError(
      send.error.code === 'P4201' ? 409 : 500,
      send.error.code === 'P4201' ? send.error.message : 'Could not queue the messages.',
    );
  return send.data as string;
}
