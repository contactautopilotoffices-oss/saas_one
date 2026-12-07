import { randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { rerank } from './rerank';
import { hasActiveFilter, specFromFilters } from './filters';
import { attachSnippets, parseFilters, searchMatchArgs } from './filter-search';
import { CandidateActionError, readRecordColumns, RESUME_COLUMNS, toRecord, type RecordRow } from './records';
import { eligibleCandidateIds } from './candidate-consent';
import { channelEnabled } from './hrms-notifications';
import { loadRecruitmentConfig, openRequisitionPosition } from './requisitions';
import type { Actor } from './actions';
import { requireApplicationLink, sendingMailboxes } from './outreach-campaigns';
import type { MatchChannel, MatchOverview } from './types';

const jobs = 'recruitment_match_jobs',
  matches = 'recruitment_match_candidates';

export async function rankMatchBatch(client: SupabaseClient, requestId?: string, rank = rerank) {
  const lease = randomUUID();
  const claim = await client.rpc('recruitment_claim_filtered_matches', { p_lease: lease, p_request: requestId ?? null });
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
  let prepared = job.status === 'ranking';
  try {
    const position = await client.from('candidate_positions').select('title,location,jd_text,summary,filters,prefer')
      .eq('organization_id', job.organization_id).eq('id', job.position_id).single();
    if (position.error) throw position.error;
    const filters = parseFilters(position.data.filters);
    // Older positions may have only a title and city instead of saved JD filters.
    if (!hasActiveFilter(filters)) {
      filters.keywords = [{ text: position.data.title, required: true }];
      if (position.data.location) filters.locations = [position.data.location];
    }
    if (!prepared) {
      const pool = await client.rpc('recruitment_prepare_filtered_matches', {
        ...searchMatchArgs(job.organization_id, filters), p_request: job.requisition_id, p_lease: lease,
      });
      if (pool.error) throw pool.error;
      if (!pool.data) return false;
      prepared = true;
    }
    const batch = await client
      .from(matches)
      .select('candidate_id,application_id')
      .eq('requisition_id', job.requisition_id)
      .eq('reviewed', false)
      .order('candidate_id')
      .limit(job.status === 'queued' ? 8 : 20);
    if (batch.error) throw batch.error;
    if (batch.data.length) {
      const [profiles, eligible] = await Promise.all([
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
      if (profiles.error) throw profiles.error;
      const records = (profiles.data as unknown as RecordRow[])
        .filter((row) => eligible.has(row.candidate_id))
        .map(toRecord);
      const visible = new Set(records.map((r) => r.id));
      for (const row of batch.data)
        if (!visible.has(row.application_id)) results.push({ id: row.candidate_id, score: null });
      if (records.length) {
        if (filters.keywords.length) await attachSnippets(client, job.organization_id, records, filters.keywords);
        const spec = specFromFilters(filters, position.data.prefer ?? {});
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
    if (!prepared) {
      // A failed search is not an empty shortlist. Keep the job queued for the next lease.
      const retry = await client.from(jobs).update({ last_error: issue })
        .eq('requisition_id', job.requisition_id).eq('lease', lease);
      if (retry.error) throw retry.error;
      return false;
    }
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

export async function matchOverview(client: SupabaseClient, org: string, id: string, page: number, channel: MatchChannel = 'whatsapp'): Promise<MatchOverview> {
  const { data, error } = await client.rpc('recruitment_read_matches', {
    p_org: org, p_request: id, p_page: page, p_channels: channel === 'both' ? ['whatsapp','email'] : [channel],
  });
  if (error) throw error;
  if (!data) throw new CandidateActionError(404, 'Approved hiring request not found.');
  return data;
}

export async function restartRequestMatches(client: SupabaseClient, org: string, id: string, revision: string | null) {
  const { error } = await client.rpc('recruitment_restart_matches', { p_org: org, p_request: id, p_revision: revision });
  if (error) throw new CandidateActionError(error.code === 'P4201' ? 409 : 500, error.message);
}

export async function sendRequestMatches(client: SupabaseClient, org: string, id: string, by: Actor,
  options: { resend?: boolean; candidateId?: string; revision?: string | null; channel?: MatchChannel } = {}) {
  const settings = (await loadRecruitmentConfig(client, org)).outreach;
  const channel = options.channel ?? 'whatsapp';
  const template = (kind: 'email' | 'whatsapp') => {
    if (channel !== kind && channel !== 'both') return null;
    const label = kind === 'email' ? 'Email' : 'WhatsApp';
    if (!channelEnabled(settings, 'campaign_manual', kind))
      throw new CandidateActionError(409, label + ' outreach is disabled in HR Configs.');
    const selected = settings.templates.find(t => t.channel === kind && t.id === settings.auto[kind === 'email' ? 'emailTemplateId' : 'whatsappTemplateId']);
    if (!selected || (kind === 'whatsapp' && !selected.campaign))
      throw new CandidateActionError(409, 'Choose a job-opening template for ' + label + ' in Outreach settings.');
    return selected;
  };
  const whatsapp = template('whatsapp'), email = template('email');
  requireApplicationLink(whatsapp,email);
  const mailbox = email ? (await sendingMailboxes(client,org))[0]?.id : null;
  if (email && !mailbox) throw new CandidateActionError(409, 'Connect a sending mailbox through Zoho Mail in Recruitment.');
  const send = await client.rpc('recruitment_dispatch_match_channels', {
    p_resend: options.resend ?? false, p_candidate: options.candidateId ?? null, p_revision: options.revision ?? null,
    p_org: org,
    p_request: id,
    p_user: by.id,
    p_name: by.name,
    p_whatsapp: whatsapp, p_email: email, p_mailbox: mailbox ?? null,
  });
  if (send.error)
    throw new CandidateActionError(
      send.error.code === 'P4201' ? 409 : 500,
      send.error.code === 'P4201' ? send.error.message : 'Could not queue the messages.',
    );
  return send.data as string;
}
