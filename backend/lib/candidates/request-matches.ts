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
  const shortlist = () => client.from('recruitment_match_shortlist').select('candidate_id,full_name,score,status,reason', { count: 'exact' })
    .eq('organization_id', org).eq('requisition_id', id);
  const count = () => client.from('recruitment_match_shortlist').select('candidate_id', { count: 'exact', head: true })
    .eq('organization_id', org).eq('requisition_id', id);
  const [position, job, list, unsent, resendable] = await Promise.all([
    client.from('recruitment_match_positions').select('position_status').eq('organization_id', org).eq('requisition_id', id).maybeSingle(),
    client.from(jobs).select('status,revision,last_error').eq('organization_id', org).eq('requisition_id', id).maybeSingle(),
    shortlist().order('score', { ascending: false }).order('candidate_id').range(page * 40, page * 40 + 39),
    count().is('status', null), count().in('status', ['sent', 'failed', 'skipped']),
  ]);
  for (const response of [position, job, list, unsent, resendable]) if (response.error) throw response.error;
  if (!position.data) throw new CandidateActionError(404, 'Approved hiring request not found.');
  return {
    open: position.data.position_status === 'open', job: job.data, total: list.count ?? 0,
    unsent: unsent.count ?? 0, resendable: resendable.count ?? 0,
    rows: (list.data ?? []).map(row => ({ id: row.candidate_id, name: row.full_name, score: row.score, status: row.status, reason: row.reason })),
  };
}

export async function restartRequestMatches(client: SupabaseClient, org: string, id: string, revision: string | null) {
  const { error } = await client.rpc('recruitment_restart_matches', { p_org: org, p_request: id, p_revision: revision });
  if (error) throw new CandidateActionError(error.code === 'P4201' ? 409 : 500, error.message);
}

export async function sendRequestMatches(client: SupabaseClient, org: string, id: string, by: Actor,
  options: { resend?: boolean; candidateId?: string; revision?: string | null } = {}) {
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
  const send = await client.rpc('recruitment_dispatch_matches', {
    p_resend: options.resend ?? false, p_candidate: options.candidateId ?? null, p_revision: options.revision ?? null,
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
