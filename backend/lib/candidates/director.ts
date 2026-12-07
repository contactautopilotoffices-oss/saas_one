import type { SupabaseClient } from '@supabase/supabase-js';
import { allRows } from './paged-rows';
import { canDecide, requisitionAccess, toRequisition } from './requisitions';
import { canApproveOffer } from './hiring';

export type Scope = { department: string | null; property: string | null };
type Review = { level: string | null; action: string; by_name: string | null; created_at: string };
export type DirectorItem = Scope & {
  id: string;
  kind: 'Request' | 'Offer';
  title: string;
  owner: string;
  since: string;
  reason: string;
  amount: number | null;
  limit: number | null;
  hrReview: Review | null;
};
function lastHrReview(events: Review[]) {
  return (
    events.filter((e) => e.level === 'hr_head').sort((a, b) => b.created_at.localeCompare(a.created_at))[0] ??
    null
  );
}
export type DirectorReport = {
  inbox: DirectorItem[];
  holidays: string[];
  positions: (Scope & { id: string; title: string; target: number; opened: string })[];
  offers: (Scope & {
    id: string;
    title: string;
    status: string;
    released_at: string | null;
    response_at: string | null;
    joined_at: string | null;
    joining_date: string | null;
  })[];
  pipeline: (Scope & { stage: string; total: number })[];
  plan: (Scope & { in_plan: boolean | null; total: number })[];
  waits: (Scope & { id: string; title: string; owner: string | null; task: string; since: string })[];
  events: (Scope & { at: string; title: string; actor: string | null; event: string })[];
};

export async function directorInbox(client: SupabaseClient, org: string, user: string) {
  const access = await requisitionAccess(client, user, org);
  const cfg = access.config;
  const offerRole = [cfg.director.userId, cfg.director.backupUserId].includes(user);
  const [requests, offers] = await Promise.all([
    allRows<Record<string, unknown> & { reviews: Review[] }>((a, b) =>
      client
        .from('recruitment_requisitions')
        .select(
          'id,status,raised_by,raised_by_name,created_at,role_title,department,form_details,budget_max_ctc,in_plan,current_level,current_approver_id,level_entered_at,approval_route,reviews:recruitment_requisition_approvals!requisition_id(level,action,by_name,created_at)',
        )
        .eq('organization_id', org)
        .eq('current_level', 'director')
        .in('status', ['submitted', 'on_hold'])
        .is('deleted_at', null)
        .order('id')
        .range(a, b),
    ),
    offerRole
      ? allRows<{
          id: string;
          proposed_ctc: number;
          band_max: number | null;
          level_entered_at: string | null;
          created_at: string;
          created_by: string;
          approval_submitted_by: string | null;
          created_by_name: string | null;
          reviews: Review[];
          position: { title: string; department: string | null } | null;
          request: { department: string | null; form_details: { property?: { name: string } } | null } | null;
        }>((a, b) =>
          client
            .from('recruitment_offers')
            .select(
              'id,proposed_ctc,band_max,level_entered_at,created_at,created_by,approval_submitted_by,created_by_name,position:candidate_positions!position_id(title,department),request:recruitment_requisitions!requisition_id(department,form_details),reviews:recruitment_offer_events!offer_id(level,action,by_name,created_at)',
            )
            .eq('organization_id', org)
            .eq('current_level', 'director')
            .eq('status', 'pending')
            .order('id')
            .range(a, b),
        )
      : [],
  ]);
  const inbox: DirectorItem[] = [];
  for (const row of requests) {
    const r = toRequisition(row, new Map(), new Date());
    if (!canDecide(r, user, access)) continue;
    inbox.push({
      id: r.id,
      kind: 'Request',
      title: r.roleTitle,
      department: r.department,
      property: r.formDetails?.property?.name ?? null,
      owner: r.raisedByName ?? 'Requester',
      since: r.levelEnteredAt ?? r.createdAt,
      hrReview: lastHrReview(row.reviews ?? []),
      reason:
        r.inPlan === false
          ? 'Outside the headcount plan'
          : r.budgetMaxCtc != null && cfg.directorCtcLevel != null && r.budgetMaxCtc > cfg.directorCtcLevel
            ? 'Above the director CTC threshold'
            : 'Routed for director review',
      amount: r.budgetMaxCtc,
      limit: cfg.directorCtcLevel,
    });
  }
  for (const o of offers)
    if (canApproveOffer(o, user))
      inbox.push({
        id: o.id,
        kind: 'Offer',
        title: o.position?.title ?? 'Offer',
        department: o.request?.department ?? o.position?.department ?? null,
        property: o.request?.form_details?.property?.name ?? null,
        owner: o.created_by_name ?? 'HR',
        since: o.level_entered_at ?? o.created_at,
        hrReview: lastHrReview(o.reviews ?? []),
        reason:
          o.band_max != null && o.proposed_ctc > o.band_max
            ? 'Offer above the approved band'
            : 'Director approval required',
        amount: o.proposed_ctc,
        limit: o.band_max,
      });
  return { inbox: inbox.sort((a, b) => a.since.localeCompare(b.since)), holidays: access.holidays ?? [] };
}
