import { openOpporaSession } from './opporaClient';
import { buildLinkedinNodes, toonNumber, toonList, usableLinkedinAccountIds } from './abmLinkedinSequence';
import type { CsvLead } from '@/frontend/lib/crm/abmOutreach';
import type { LinkedinOverrides } from '@/frontend/lib/crm/abmMessages';

/**
 * Enrol a campaign's leads in an Oppora LinkedIn sequence and launch it.
 *
 * This is what makes the LinkedIn half of the cadence automatic. For each
 * campaign run it builds a fresh sequence, because Oppora refuses to attach
 * new leads to a sequence that is already sending:
 *
 *   1. find a LinkedIn account that can send
 *   2. make a list and put the leads in it
 *   3. create the sequence and save its four steps
 *   4. attach the list and the account
 *   5. launch
 *
 * LAUNCHING SENDS REAL CONNECTION REQUESTS from a real person's LinkedIn
 * profile. It runs only from the Find & run button, which a CRM admin presses
 * on purpose. Oppora enforces the account's daily invite cap, so a large list
 * is drip-fed over days rather than sent at once.
 *
 * Every failure is returned, never thrown: the WhatsApp side of the campaign
 * has already started by the time this runs, and a LinkedIn problem must be
 * reported without undoing it.
 */

export interface LinkedinEnrolment {
    ok: boolean;
    sequence_id?: number;
    list_id?: number;
    enrolled?: number;
    skipped_no_linkedin?: number;
    url?: string;
    error?: string;
    detail?: string;
    /** Which step failed, so the status line can say so. */
    step?: string;
}

export async function enrolInLinkedinSequence(opts: {
    campaignName: string;
    area: string | null;
    leads: CsvLead[];
    /** Saved edits to the LinkedIn wording, and the chosen icebreaker. */
    overrides?: LinkedinOverrides | null;
    icebreaker?: string | null;
    /**
     * A sequence and list an earlier run already built. When given, nothing
     * new is created: the existing sequence is given its audience and
     * launched, so a rescue never leaves a second, duplicate sequence (and a
     * second set of invites) behind.
     */
    existing?: { sequence_id: number; list_id: number } | null;
}): Promise<LinkedinEnrolment> {
    const withLinkedin = opts.leads.filter((l) => (l.linkedin_url || '').includes('linkedin.com/'));
    const skipped = opts.leads.length - withLinkedin.length;
    if (withLinkedin.length === 0) {
        return { ok: false, step: 'leads', error: 'None of these leads has a LinkedIn URL', skipped_no_linkedin: skipped };
    }

    const session = await openOpporaSession();
    if (!session.ok) return { ok: false, step: 'connect', error: session.error };
    const call = session.call;
    const fail = (step: string, r: { error?: string; detail?: string }): LinkedinEnrolment =>
        ({ ok: false, step, error: r.error || 'Oppora call failed', detail: r.detail });

    // 1. An account that can actually send.
    const accounts = await call('list_linkedin_accounts', {});
    if (!accounts.ok) return fail('accounts', accounts);
    const accountIds = usableLinkedinAccountIds(accounts.data || '');
    if (accountIds.length === 0) {
        return {
            ok: false, step: 'accounts',
            error: 'No LinkedIn account in Oppora can send right now',
            detail: 'Connect or reconnect one at app.oppora.ai under LinkedIn automation.',
        };
    }

    let listId: number;
    let sequenceId: number;

    if (opts.existing?.sequence_id && opts.existing?.list_id) {
        listId = opts.existing.list_id;
        sequenceId = opts.existing.sequence_id;
    } else {
        // 2. A list holding these people. The stamp keeps reruns of a reused
        //    campaign name apart, since create_list is idempotent on its name.
        const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ');
        const label = `ABM ${opts.campaignName} ${stamp}`.slice(0, 190);

        const list = await call('create_list', { name: label });
        if (!list.ok) return fail('list', list);
        const newListId = toonNumber(list.data || '', 'id');
        if (!newListId) return { ok: false, step: 'list', error: 'Oppora did not return a list id', detail: (list.data || '').slice(0, 300) };

        listId = newListId;
        for (let i = 0; i < withLinkedin.length; i += 100) {
            const chunk = withLinkedin.slice(i, i + 100).map((l) => ({
                first_name: l.first_name,
                last_name: l.last_name,
                linkedin: l.linkedin_url,
                title: l.designation,
                phone: l.phone,
                email: l.email,
                company_name: l.company,
                company_domain: l.company_domain,
                source: 'abm-crm',
            }));
            const saved = await call('create_leads_bulk', { leads: chunk, list_id: listId }, 120_000);
            if (!saved.ok) return { ...fail('leads', saved), list_id: listId };
        }

        // 3. The sequence and its steps.
        const created = await call('create_sequence_campaign', { name: label });
        if (!created.ok) return { ...fail('sequence', created), list_id: listId };
        const newSequenceId = toonNumber(created.data || '', 'campaign_id');
        if (!newSequenceId) {
            return { ok: false, step: 'sequence', error: 'Oppora did not return a sequence id', detail: (created.data || '').slice(0, 300), list_id: listId };
        }
        sequenceId = newSequenceId;
        const steps = await call('save_sequence', { campaign_id: sequenceId, nodes: buildLinkedinNodes(opts.area, opts.overrides, opts.icebreaker) });
        if (!steps.ok) return { ...fail('steps', steps), sequence_id: sequenceId, list_id: listId };

        // Respect Do Not Contact and stop on a reply. Not fatal if it fails: these
        // are Oppora's defaults for a new sequence, this only makes them explicit.
        await call('update_sequence_settings', {
            campaign_id: sequenceId, skip_dnc: true, stop_tracking_on_reply: true,
        });
    }
    const url = `https://app.oppora.ai/campaigns-v2/${sequenceId}/overview`;
    const partial = { sequence_id: sequenceId, list_id: listId, url };

    // Resuming: a sequence that is already live is left exactly as it is.
    // Oppora refuses audience changes on a sending sequence, and touching it
    // again could only risk a second round of invites.
    if (opts.existing) {
        const before = await call('get_sequence', { campaign_id: sequenceId });
        const st = before.ok ? sequenceState(before.data || '') : null;
        if (st && st.status !== 'draft') {
            return { ok: true, ...partial, enrolled: st.enrolled ?? undefined, skipped_no_linkedin: skipped };
        }
        // Still a draft, so nothing has been sent and the steps can be
        // replaced safely. Sequences built before the accepted-invite check
        // existed get it now, otherwise Oppora would message people who never
        // accepted.
        if (before.ok && !(before.data || '').includes('linkedin_connected')) {
            const steps = await call('save_sequence', { campaign_id: sequenceId, nodes: buildLinkedinNodes(opts.area, opts.overrides, opts.icebreaker) });
            if (!steps.ok) return { ...fail('steps', steps), ...partial };
        }
    }

    // A sending window. Oppora refuses to launch without one ("No sending
    // schedule"), and that refusal is exactly why the first ABM sequence sat
    // in draft and sent nothing. The window is Indian business hours, so
    // invites land while the people we are writing to are at work.
    const schedule = await ensureAbmSchedule(call);
    if (!schedule.ok) return { ...fail('schedule', schedule), ...partial };
    const scheduled = await call('update_sequence_settings', { campaign_id: sequenceId, schedule_id: schedule.id });
    if (!scheduled.ok) return { ...fail('schedule', scheduled), ...partial };

    // 4. Audience and sender.
    const attached = await call('attach_sequence_audience', {
        campaign_id: sequenceId, list_ids: [listId], linkedin_account_ids: [accountIds[0]],
    });
    if (!attached.ok) return { ...fail('audience', attached), ...partial };

    // 5. Launch. Oppora wants the caller to state what the sequence will do,
    //    and refuses if that does not match, so the list is read back from it
    //    rather than assumed.
    const current = await call('get_sequence', { campaign_id: sequenceId });
    const actions = current.ok ? toonList(current.data || '', 'launch_actions') : [];
    const launched = await call('activate_sequence', {
        campaign_id: sequenceId,
        actions: actions.length ? actions : ['linkedin_invite', 'linkedin_message', 'linkedin_follow_up'],
    }, 120_000);
    if (!launched.ok) {
        const blockers = launchBlockers(launched.detail || '');
        return {
            ...fail('launch', launched), ...partial,
            ...(blockers.length ? { error: `Oppora would not launch: ${blockers.join('; ')}` } : {}),
        };
    }

    // 6. Believe Oppora, not the reply. A refusal can come back as an
    //    ordinary text reply rather than an error, and the old code then
    //    reported "launched for 25 people" by falling back to the number it
    //    sent, while the sequence sat in draft with nobody enrolled. So the
    //    sequence is read back, and only a sequence that left draft counts.
    const after = await call('get_sequence', { campaign_id: sequenceId });
    const state = after.ok ? sequenceState(after.data || '') : null;
    if (!state || state.status === 'draft') {
        return {
            ok: false,
            step: 'launch',
            error: 'Oppora did not activate the LinkedIn sequence',
            ...(launchBlockers(launched.data || '').length
                ? { error: `Oppora would not launch: ${launchBlockers(launched.data || '').join('; ')}` } : {}),
            detail: `It is still ${state?.status ?? 'unreadable'} with ${state?.enrolled ?? 0} enrolled. Oppora said: ${(launched.data || '').replace(/\s+/g, ' ').slice(0, 300)}`,
            ...partial,
        };
    }

    return {
        ok: true,
        ...partial,
        enrolled: state.enrolled ?? toonNumber(launched.data || '', 'enrolled') ?? undefined,
        skipped_no_linkedin: skipped,
    };
}

/** status and enrolled_leads, read from a get_sequence reply. */
export function sequenceState(text: string): { status: string; enrolled: number | null } | null {
    const status = text.match(/^\s*status:\s*"?([a-z_]+)"?\s*$/m)?.[1];
    if (!status) return null;
    return { status, enrolled: toonNumber(text, 'enrolled_leads') };
}

/** The sending window every ABM LinkedIn sequence uses. */
export const ABM_SCHEDULE = {
    name: 'ABM business hours (IST)',
    from_time: '10:00',
    to_time: '19:00',
    timezone: 'Asia/Kolkata',
    days: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'],
} as const;

type OpporaCall = (name: string, args: Record<string, unknown>, timeoutMs?: number) =>
    Promise<{ ok: boolean; data?: string; error?: string; detail?: string }>;

/** Find the ABM schedule by name, or create it once. */
export async function ensureAbmSchedule(call: OpporaCall): Promise<{ ok: true; id: number } | { ok: false; error: string; detail?: string }> {
    const listed = await call('list_schedules', { limit: 100 });
    if (listed.ok) {
        const id = scheduleIdByName(listed.data || '', ABM_SCHEDULE.name);
        if (id) return { ok: true, id };
    }
    const created = await call('create_schedule', { ...ABM_SCHEDULE, days: [...ABM_SCHEDULE.days] });
    if (!created.ok) return { ok: false, error: created.error || 'Could not create a sending schedule', detail: created.detail };
    const id = toonNumber(created.data || '', 'schedule_id') ?? toonNumber(created.data || '', 'id');
    if (!id) return { ok: false, error: 'Oppora did not return a schedule id', detail: (created.data || '').slice(0, 300) };
    return { ok: true, id };
}

/** The id of a named schedule in a list_schedules reply (TOON table rows). */
export function scheduleIdByName(text: string, name: string): number | null {
    for (const line of text.split('\n')) {
        const m = line.match(/^\s*(\d+),"?([^,"]+)"?,/);
        if (m && m[2].trim() === name) return Number(m[1]);
    }
    return null;
}

/**
 * The titles of the blockers in an activate_sequence refusal, e.g.
 * "No sending schedule". Rows look like `Schedule,blocker,No sending schedule,...`.
 */
export function launchBlockers(text: string): string[] {
    const out: string[] = [];
    for (const line of text.split('\n')) {
        const m = line.match(/^\s*"?[^,"]+"?,blocker,"?([^,"]+)"?/);
        if (m && !out.includes(m[1].trim())) out.push(m[1].trim());
    }
    return out;
}
