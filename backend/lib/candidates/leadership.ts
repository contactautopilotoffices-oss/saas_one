import type { SupabaseClient } from '@supabase/supabase-js';
import { loadHrRules, permits, departmentKey, leaders, logDelivery } from './hr-routing';
import { leadershipCopy } from './leadership-copy';
import { headOfDepartment, loadRecruitmentConfig } from './requisitions';
import { parsePhone } from './normalize';
import { leadershipEmail } from './leadership-email';
import type { FlowDeps } from './hiring';
import { deliveryChannels } from './hrms-notifications';
import type { OrgPerson } from './org-workflow';

export async function leadership(db: SupabaseClient, org: string, department: string | null) {
  if (!department) return [];
  const [rules, config, people] = await Promise.all([
    loadHrRules(db, org),
    loadRecruitmentConfig(db, org),
    db.rpc('recruitment_org_people', { p_org: org }),
  ]);
  if (people.error) throw people.error;
  const ids = leaders(
    people.data as OrgPerson[],
    headOfDepartment(config, department),
    rules.routes[departmentKey(department)]?.overrides ?? [],
  ).filter((p) => permits(rules, p.id, 'leadership'));
  if (!ids.length) return [];
  const { data, error } = await db
    .from('users')
    .select('id,email,phone')
    .in(
      'id',
      ids.map((p) => p.id),
    )
    .is('deleted_at', null);
  if (error) throw error;
  return ids.flatMap((p) => {
    const u = data.find((row) => row.id === p.id);
    return u ? [{ ...p, email: !!u.email, whatsapp: !!parsePhone(u.phone ?? '').key }] : [];
  });
}
export const leadershipPath = (id: string) => '/interview-brief/' + id;

export async function dispatchAlerts(
  db: SupabaseClient,
  depsFor: (org: string) => FlowDeps,
  deadline: number,
  interviewId?: string,
) {
  const table = 'recruitment_interview_alerts';
  let query = db.from(table).select('*').lte('due_at', new Date().toISOString()).order('due_at').limit(20);
  if (interviewId) query = query.eq('interview_id', interviewId);
  const pending = await query;
  if (pending.error) throw pending.error;
  for (const alert of pending.data) {
    if (Date.now() > deadline) break;
    const lease = new Date(Date.now() + 300000).toISOString();
    const lock = await db
      .from(table)
      .update({ due_at: lease, attempts: alert.attempts + 1 })
      .eq('id', alert.id)
      .eq('due_at', alert.due_at)
      .select('id')
      .maybeSingle();
    if (lock.error) throw lock.error;
    if (!lock.data) continue;

    const save = async (values: object) => {
      const res = await db.from(table).update(values).eq('id', alert.id).eq('due_at', lease).select('id').maybeSingle();
      if (res.error) throw res.error;
      return !!res.data;
    };
    try {
      const { data: row, error } = await db
        .from('recruitment_interviews')
        .select('id,organization_id,position_id,candidate_id,at_local,round,mode,venue,leadership_ids,status')
        .eq('id', alert.interview_id)
        .single();
      if (error) throw error;
      const org = row.organization_id;
      const [pos, candidate, cards] = await Promise.all([
        db
          .from('candidate_positions')
          .select('title,department')
          .eq('organization_id', org)
          .eq('id', row.position_id)
          .single(),
        db
          .from('candidates')
          .select('full_name')
          .eq('organization_id', org)
          .eq('id', row.candidate_id)
          .is('removed_at', null)
          .is('do_not_contact_at', null)
          .maybeSingle(),
        db.from('recruitment_scorecards').select('panel_name').eq('organization_id', org).eq('interview_id', row.id),
      ]);
      if (pos.error || candidate.error || cards.error) throw pos.error || candidate.error || cards.error;
      if (!candidate.data || row.status === 'done') {
        await save({ due_at: null });
        continue;
      }
      const ids = (await leadership(db, org, pos.data.department)).filter((p) => row.leadership_ids.includes(p.id));
      if (!ids.length) {
        await save({ due_at: null });
        continue;
      }
      const contacts = await db
        .from('users')
        .select('id,full_name,email,phone')
        .in(
          'id',
          ids.map((p) => p.id),
        )
        .is('deleted_at', null);
      if (contacts.error) throw contacts.error;
      const deps = depsFor(org),
        path = leadershipPath(row.id),
        url = deps.appUrl + path;
      if (!deps.appUrl) throw Error('Missing application URL');
      const copy = leadershipCopy(
        alert.event,
        candidate.data.full_name,
        pos.data.title,
        pos.data.department,
        row.round,
        row.at_local,
        cards.data.map((c) => c.panel_name).join(', '),
        row.mode,
        row.venue,
      );
      const done = new Set<string>(alert.delivered);
      if (Date.now() > deadline) {
        await save({ due_at: new Date().toISOString() });
        break;
      }
      let failed = false;
      for (const u of contacts.data)
        for (const channel of deliveryChannels) {
          const key = u.id + ':' + channel,
            phone = parsePhone(u.phone ?? '').key;
          if (done.has(key) || (channel === 'email' && !u.email) || (channel === 'whatsapp' && !phone)) continue;
          if (!(await save({ delivered: [...done] }))) break;
          let ok = false;
          try {
            if (channel === 'email') await deps.sendEmail(u.email, copy.title, leadershipEmail('Autopilot', copy, url));
            if (channel === 'app') {
              if (!deps.notifyInApp) throw Error('Inbox unavailable');
              await deps.notifyInApp([u.id], {
                organizationId: org,
                title: copy.title,
                message: copy.details.slice(0, 500),
                deepLink: path,
              });
            }
            if (channel === 'whatsapp') {
              const result = await deps.sendWhatsApp?.({
                phone: '91' + phone,
                userName: u.full_name,
                campaignName: process.env.AISENSY_STAFF_INTERVIEW_UPDATE_CAMPAIGN || 'hr_staff_interview_update_v1',
                templateParams: copy.whatsapp(u.full_name, url),
              });
              if (!result?.success) throw Error('WhatsApp failed');
            }
            ok = true;
            done.add(key);
          } catch {
            failed = true;
          }
          if (ok) await save({ delivered: [...done] });
          await logDelivery(db, org, row.candidate_id, channel, u.full_name, copy.title, ok, row.position_id);
        }
      await save({ delivered: [...done], due_at: failed && alert.attempts < 3 ? lease : null });
    } catch (e) {
      console.error('[interview alert]', alert.id, e);
      if (alert.attempts >= 3) await save({ due_at: null });
    }
  }
}
