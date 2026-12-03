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

    // 2. A list holding these people. The stamp keeps reruns of a reused
    //    campaign name apart, since create_list is idempotent on its name.
    const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ');
    const label = `ABM ${opts.campaignName} ${stamp}`.slice(0, 190);

    const list = await call('create_list', { name: label });
    if (!list.ok) return fail('list', list);
    const listId = toonNumber(list.data || '', 'id');
    if (!listId) return { ok: false, step: 'list', error: 'Oppora did not return a list id', detail: (list.data || '').slice(0, 300) };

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
    const sequenceId = toonNumber(created.data || '', 'campaign_id');
    if (!sequenceId) {
        return { ok: false, step: 'sequence', error: 'Oppora did not return a sequence id', detail: (created.data || '').slice(0, 300), list_id: listId };
    }
    const url = `https://app.oppora.ai/campaigns-v2/${sequenceId}/overview`;
    const partial = { sequence_id: sequenceId, list_id: listId, url };

    const steps = await call('save_sequence', { campaign_id: sequenceId, nodes: buildLinkedinNodes(opts.area, opts.overrides, opts.icebreaker) });
    if (!steps.ok) return { ...fail('steps', steps), ...partial };

    // Respect Do Not Contact and stop on a reply. Not fatal if it fails: these
    // are Oppora's defaults for a new sequence, this only makes them explicit.
    await call('update_sequence_settings', {
        campaign_id: sequenceId, skip_dnc: true, stop_tracking_on_reply: true,
    });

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
    if (!launched.ok) return { ...fail('launch', launched), ...partial };

    return {
        ok: true,
        ...partial,
        enrolled: toonNumber(launched.data || '', 'enrolled') ?? withLinkedin.length,
        skipped_no_linkedin: skipped,
    };
}
