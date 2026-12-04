import { createHash } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { headOfDepartment, loadRecruitmentConfig } from '../candidates/requisitions';
import { addDays, daysBetween, indiaDate, listedClearance, type LifecycleCase } from './lifecycle';

type Recipient = 'hr_ops' | 'hr_head' | 'director' | 'hod';
type Notice = { key: string; title: string; role?: Recipient; ownerId?: string; userId?: string };
const indiaTime = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

export function lifecycleNotices(record: LifecycleCase, today: string, time = '00:00'): Notice[] {
    const notices: Notice[] = [];
    const approval = record.data.approval;
    if (approval?.status === 'pending') notices.push({ key: `approval:${approval.requestVersion ?? 'legacy'}`,
        title: record.kind === 'onboarding' ? 'Onboarding approval waiting' : 'Offboarding approval waiting', userId: approval.currentApproverId });
    if (record.kind === 'onboarding') {
        const data = record.data;
        if (record.stage === 'prejoining' && !data.reconfirmation && today >= addDays(data.plannedDate, -7) && today <= data.plannedDate) {
            notices.push({ key: `reconfirm:${data.plannedDate}`, title: 'Joining reconfirmation due', role: 'hr_ops' });
        }
        if (record.stage !== 'induction') return notices;
        const tasks: Notice[] = Object.entries(data.plan ?? {}).flatMap(([item, plan]) => {
            if (!plan || today < plan.date || data.tasks[item as keyof typeof data.tasks]) return [];
            return [{ key: `task:${item}:${plan.date}`, title: 'Onboarding task due', ownerId: plan.ownerId }];
        });
        for (const item of Object.keys(data.concerns ?? {})) {
            const date = data.tasks[item as keyof typeof data.tasks];
            if (date) tasks.push({ key: `check-in:${item}:${date}`, title: 'Onboarding check-in flagged for HR', role: 'hr_head' });
        }
        if (data.probationEnd && data.probation !== 'confirmed' && today >= addDays(data.probationEnd, -30)) {
            const due = today >= data.probationEnd;
            tasks.push({ key: `probation:${data.probationEnd}:${due ? 'end' : 'review'}`, title: due ? 'Probation decision overdue' : 'Probation review due', ownerId: data.managerId });
            tasks.push({ key: `probation:${data.probationEnd}:${due ? 'end' : 'review'}`, title: due ? 'Probation decision overdue' : 'Probation review due', role: 'hr_head' });
        }
        return [...notices, ...tasks];
    }
    const data = record.data;
    if (!data.lastDay || ['withdrawn', 'closed'].includes(record.stage)) return notices;
    for (const item of listedClearance(data)) {
        if (data.clearance[item] === 'cleared') continue;
        const plan = data.clearancePlan?.[item];
        const due = plan?.date ?? data.lastDay;
        const late = daysBetween(due, today);
        if (late >= 7) notices.push({ key: `clearance:${item}:${due}:7`, title: 'Offboarding clearance seven days overdue', role: 'director' });
        else if (late >= 3) notices.push({ key: `clearance:${item}:${due}:3`, title: 'Offboarding clearance three days overdue', role: 'hod' });
        else if (late >= 0) notices.push({ key: `clearance:${item}:${due}:0`, title: 'Offboarding clearance due', ownerId: plan?.ownerId, role: 'hr_ops' });
    }
    if (data.deadlineDays && !data.paidOn) {
        const elapsed = daysBetween(data.lastDay, today) / data.deadlineDays;
        const threshold = elapsed >= .9 ? { ratio: 90, role: 'director' } as const : elapsed >= .75 ? { ratio: 75, role: 'hr_head' } as const :
            elapsed >= .5 ? { ratio: 50, role: 'hr_ops' } as const : null;
        if (threshold) notices.push({ key: `settlement:${data.lastDay}:${data.deadlineDays}:${threshold.ratio}`,
            title: `Offboarding settlement timeline at ${threshold.ratio}% threshold`, role: threshold.role });
    }
    if (data.accessSchedule && `${today}T${time}` >= `${data.accessSchedule.date}T${data.accessSchedule.time}` && !data.tasks['Access revocation']) {
        notices.push({ key: `access:${data.accessSchedule.date}:${data.accessSchedule.time}`, title: 'Access revocation confirmation due', role: 'hr_ops' });
    }
    return notices;
}

export function lifecycleNoticeId(orgId: string, caseId: string, key: string, userId: string) {
    const hex = createHash('sha256').update(JSON.stringify([orgId, caseId, key, userId])).digest('hex');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export async function runLifecycleReminders(client: SupabaseClient, now = new Date(), stopAt = Date.now() + 10_000) {
    const today = indiaDate(now);
    const time = indiaTime.format(now);
    let sent = 0;
    for (let offset = 0; Date.now() < stopAt; offset += 200) {
        const { data, error } = await client.from('hr_lifecycle_cases').select('*')
            .in('stage', ['prejoining', 'induction', 'notice', 'clearance', 'settlement_ready', 'released'])
            .order('id').range(offset, offset + 199);
        if (error && ['42P01', 'PGRST205'].includes(error.code ?? '')) return sent;
        if (error) throw error;
        const groups = new Map<string, LifecycleCase[]>();
        for (const row of data ?? []) {
            groups.set(row.organization_id, [...(groups.get(row.organization_id) ?? []), row as LifecycleCase]);
        }
        for (const [orgId, cases] of groups) {
            if (Date.now() >= stopAt) return sent;
            const [members, profiles, config] = await Promise.all([
                client.from('organization_memberships').select('user_id, role').eq('organization_id', orgId).or('is_active.eq.true,is_active.is.null'),
                client.from('employee_profiles').select('id, user_id').eq('organization_id', orgId).not('user_id', 'is', null).or('is_active.eq.true,is_active.is.null'),
                loadRecruitmentConfig(client, orgId),
            ]);
            if (members.error || profiles.error) throw members.error ?? profiles.error;
            const staff = new Set((members.data ?? []).filter(member => !/tenant|vendor|client/.test(member.role)).map(member => member.user_id));
            const profileUsers = new Map((profiles.data ?? []).map(profile => [profile.id, profile.user_id]));
            const inserts = [];
            for (const record of cases) for (const notice of lifecycleNotices(record, today, time)) {
                const owner = notice.userId ?? (notice.ownerId && profileUsers.get(notice.ownerId));
                const named = notice.role === 'hod' ? headOfDepartment(config, record.data.department) :
                    notice.role === 'hr_head' ? config.hrHead.userId : notice.role === 'director' ? config.director.userId : null;
                const eligible = owner && staff.has(owner) ? [owner] : named && staff.has(named) ? [named] :
                    (members.data ?? []).filter(member => member.role === notice.role || (notice.role === 'hod' && member.role === 'hr_head')).map(member => member.user_id);
                for (const userId of new Set(eligible)) {
                    inserts.push({ id: lifecycleNoticeId(orgId, record.id, notice.key, userId), user_id: userId, organization_id: orgId,
                        notification_type: 'recruitment_update', title: notice.title, message: 'Review the assigned HR lifecycle item.',
                        deep_link: `/${orgId}/hr-tickets?tab=lifecycle&case=${record.id}`, is_read: false });
                }
            }
            if (inserts.length) {
                const unique = [...new Map(inserts.map(notice => [notice.id, notice])).values()];
                const result = await client.from('notifications').upsert(unique, { onConflict: 'id', ignoreDuplicates: true }).select('id');
                if (result.error) throw result.error;
                sent += result.data?.length ?? 0;
            }
        }
        if (!data || data.length < 200) break;
    }
    return sent;
}
