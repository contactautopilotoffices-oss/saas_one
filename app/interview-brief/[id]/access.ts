import { notFound, redirect } from 'next/navigation';
import { createClient } from '@/frontend/utils/supabase/server';
import { getCandidatesAdmin } from '@/backend/lib/candidates/access';
import { leadership, leadershipPath } from '@/backend/lib/candidates/leadership';
import { z } from 'zod';
export async function briefAccess(id: string) {
  if (!z.uuid().safeParse(id).success) notFound();
  const {
    data: { user },
  } = await (await createClient()).auth.getUser();
  if (!user) redirect('/login?redirect=' + encodeURIComponent(leadershipPath(id)));
  const db = getCandidatesAdmin();
  const { data: i, error } = await db
    .from('recruitment_interviews')
    .select(
      'organization_id,position_id,candidate_id,application_id,leadership_ids,leadership_options,status,round,mode,venue,at_local,duration_minutes,join_path,at',
    )
    .eq('id', id)
    .contains('leadership_ids', [user.id])
    .maybeSingle();
  if (error) throw error;
  if (!i) {
    // Staff who received the same WhatsApp button use Hiring's own access checks.
    const delivery = await db.from('recruitment_interviews')
      .select('organization_id,recruitment_report_deliveries!inner(user_id)')
      .eq('id', id)
      .eq('recruitment_report_deliveries.user_id', user.id)
      .eq('recruitment_report_deliveries.channel', 'whatsapp')
      .eq('recruitment_report_deliveries.status', 'sent')
      .maybeSingle();
    if (delivery.error) throw delivery.error;
    const org = delivery.data?.organization_id;
    if (org) redirect('/' + org + '/recruitment?view=interviews&interview=' + id);
    notFound();
  }
  const org = i.organization_id;
  const { data: p, error: pe } = await db
    .from('candidate_positions')
    .select('title,department,location,summary,jd_text')
    .eq('organization_id', org)
    .eq('id', i.position_id)
    .is('deleted_at', null)
    .maybeSingle();
  if (pe) throw pe;
  if (!p || !(await leadership(db, org, p.department, i.leadership_options?.extraIds)).some((person) => person.id === user.id)) notFound();
  const available = await db
    .from('candidates')
    .select('id')
    .eq('organization_id', org)
    .eq('id', i.candidate_id)
    .is('removed_at', null)
    .is('do_not_contact_at', null)
    .maybeSingle();
  if (!available.data || !i.application_id) notFound();
  return { db, org, i, p, user, applicationId: i.application_id };
}
