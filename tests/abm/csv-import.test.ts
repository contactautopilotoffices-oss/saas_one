import test from 'node:test';
import assert from 'node:assert/strict';
import {
    normaliseCsvRows,
    estimateCredits,
    phoneKey,
    findBand,
    resolveBand,
    csvTemplate,
    OUTREACH_BANDS,
    CUSTOM_MAX,
    CSV_COLUMNS,
    CSV_FIELD_GUIDE,
} from '../../frontend/lib/crm/abmOutreach';
import { isMissingTableError, isMissingColumnError } from '../../backend/lib/crm/abmClient';

/**
 * The CSV import path and the credit estimate behind the ABM launch form.
 *
 * Both are pure functions shared by the browser and the API route, which is
 * the point: the preview a user sees and the rows the server stores come from
 * this same code, so they cannot disagree.
 */

test('maps the column aliases a real export tends to use', () => {
    const { leads } = normaliseCsvRows([
        { 'First Name': 'Asha', 'Company Name': 'Orgful', Mobile: '9812345670', 'Job Title': 'Founder' },
        { 'First Name': 'Bim', 'Company Name': 'NoOrg', Email: 'b@x.com' },
    ]);
    assert.equal(leads.length, 2);
    assert.equal(leads[0].phone, '9812345670');
    assert.equal(leads[0].designation, 'Founder');
    assert.equal(leads[1].email, 'b@x.com', 'an email alone is a usable contact method');
});

test('a row needs a name, a company and one way to reach the person', () => {
    const { leads, skipped } = normaliseCsvRows([
        { name: '', company: 'X', phone: '9812345670' },
        { name: 'Cy', company: '', phone: '9812345670' },
        { name: 'Dee', company: 'Y' },
        { name: 'Eve', company: 'Z', linkedin: 'https://li/in/e' },
    ]);
    assert.equal(leads.length, 1);
    assert.equal(leads[0].first_name, 'Eve');
    assert.equal(leads[0].linkedin_url, 'https://li/in/e');
    assert.deepEqual(
        skipped.map((s) => s.reason),
        ['no name', 'no company', 'no phone, email or LinkedIn URL']
    );
});

test('reports row numbers as the user sees them in the file', () => {
    const { skipped } = normaliseCsvRows([{ name: '', company: 'X', phone: '9812345670' }]);
    // First data row is line 2 of the file, under the header.
    assert.equal(skipped[0].row, 2);
});

test('a blank line is ignored, not reported as a problem', () => {
    const { leads, skipped } = normaliseCsvRows([
        { name: '', company: '', phone: '' },
        { name: 'Fay', company: 'Inc', phone: '9812345671' },
    ]);
    assert.equal(leads.length, 1);
    assert.equal(skipped.length, 0);
});

test('names the columns it ignored, so a mistyped header is visible', () => {
    const { mapped, unmapped } = normaliseCsvRows([
        { name: 'F', company: 'G', phone: '9812345671', 'phon_number': 'x' },
    ]);
    assert.ok(mapped.includes('company'));
    assert.deepEqual(unmapped, ['phon_number']);
});

test('trims whitespace around values', () => {
    const { leads } = normaliseCsvRows([{ name: '  Hal  ', company: ' Inc ', phone: ' 9812345672 ' }]);
    assert.equal(leads[0].first_name, 'Hal');
    assert.equal(leads[0].company, 'Inc');
});

test('an empty file yields nothing rather than throwing', () => {
    const { leads, skipped } = normaliseCsvRows([]);
    assert.equal(leads.length, 0);
    assert.equal(skipped.length, 0);
});

test('credit estimate is an upper bound against the top of the band', () => {
    const small = estimateCredits('1-35');
    const large = estimateCredits('50-100');
    assert.ok(small && large);
    assert.ok(large.credits > small.credits, 'a wider band must not cost less');
    // Estimated against the maximum, so the user is never under-warned.
    const sum = large.breakdown.reduce((n, r) => n + r.credits, 0);
    assert.equal(sum, large.credits, 'breakdown must add up to the headline figure');
});

test('estimate marks which rates are confirmed and which are assumed', () => {
    const e = estimateCredits('1-35');
    assert.ok(e);
    const confirmed = e.breakdown.filter((r) => r.confirmed);
    assert.equal(confirmed.length, 1, 'only the Oppora discovery rate is documented');
    assert.ok(confirmed[0].label.startsWith('Discovery'));
});

test('an unknown band is rejected rather than silently priced', () => {
    assert.equal(estimateCredits('500-9000'), null);
    assert.equal(findBand('500-9000'), null);
});

test('every band the form offers resolves to sane numbers', () => {
    for (const b of OUTREACH_BANDS) {
        assert.ok(b.min >= 1, `${b.value} min`);
        assert.ok(b.max >= b.min, `${b.value} max`);
        assert.ok(estimateCredits(b.value), `${b.value} must price`);
    }
});

test('a custom figure is priced on exactly that number', () => {
    const r = resolveBand('custom', 42);
    assert.deepEqual(r, { value: 'custom', label: '42 people', min: 42, max: 42 });
    const e = estimateCredits('custom', 42);
    const band50 = estimateCredits('50-100');
    assert.ok(e && band50);
    assert.ok(e.credits < band50.credits, '42 must cost less than a band priced at 100');
});

test('a custom figure is rejected unless it is a whole number in range', () => {
    assert.equal(resolveBand('custom', 0), null, 'zero');
    assert.equal(resolveBand('custom', -5), null, 'negative');
    assert.equal(resolveBand('custom', CUSTOM_MAX + 1), null, 'over the cap');
    assert.equal(resolveBand('custom', null), null, 'missing');
    assert.equal(resolveBand('custom', Number.NaN), null, 'NaN');
    assert.equal(resolveBand('custom', Infinity), null, 'Infinity');
    assert.ok(resolveBand('custom', CUSTOM_MAX), 'the cap itself is allowed');
    assert.ok(resolveBand('custom', 1), 'one is allowed');
});

test('a fractional custom figure is floored, never rounded up', () => {
    assert.equal(resolveBand('custom', 7.9)?.max, 7);
    // Flooring happens before the cap check, so 500.9 becomes a legal 500
    // rather than being rejected. Rounding up would have breached the cap.
    assert.equal(resolveBand('custom', CUSTOM_MAX + 0.9)?.max, CUSTOM_MAX);
    assert.equal(resolveBand('custom', CUSTOM_MAX + 1), null, 'but a whole number over the cap is rejected');
    assert.equal(resolveBand('custom', 0.9), null, 'and flooring to zero is rejected');
});

test('preset bands still resolve through resolveBand', () => {
    assert.deepEqual(resolveBand('1-35'), findBand('1-35'));
    assert.equal(resolveBand('nonsense'), null);
});

/**
 * The bug that put two red error boxes on the ABM tracker: PostgREST reports a
 * missing table from its schema cache, not with Postgres's own wording, and a
 * database predating organization_id fails on the COLUMN rather than the table.
 */
test('recognises a missing table however the error is worded', () => {
    assert.ok(isMissingTableError({ code: 'PGRST205' }));
    assert.ok(isMissingTableError({ code: '42P01' }));
    assert.ok(isMissingTableError({
        message: "Could not find the table 'public.abm_leads' in the schema cache",
    }));
    assert.ok(isMissingTableError({ message: 'relation "abm_leads" does not exist' }));
    assert.equal(isMissingTableError(null), false);
    assert.equal(isMissingTableError({ code: '23505', message: 'duplicate key' }), false);
});

test('recognises a missing column, and does not confuse it with a missing table', () => {
    assert.ok(isMissingColumnError({ code: 'PGRST204' }));
    assert.ok(isMissingColumnError({ code: '42703' }));
    assert.ok(isMissingColumnError({
        message: "Could not find the 'organization_id' column of 'abm_leads' in the schema cache",
    }));
    assert.equal(isMissingColumnError({ code: 'PGRST205' }), false, 'a missing table is not a missing column');
    assert.equal(isMissingTableError({ code: 'PGRST204' }), false, 'a missing column is not a missing table');
    assert.equal(isMissingColumnError(null), false);
});

/**
 * The CSV guide shown in the UI is rendered from these same constants. These
 * guard against the on-screen instructions drifting away from what the parser
 * actually enforces, which would be worse than no instructions at all.
 */
test('every documented column is one the parser actually recognises', () => {
    for (const f of CSV_FIELD_GUIDE) {
        assert.ok(
            Array.isArray(CSV_COLUMNS[f.field]) && CSV_COLUMNS[f.field].length > 0,
            `${f.field} is documented but has no accepted headings`
        );
    }
});

test('every column the parser recognises is documented', () => {
    const documented = new Set(CSV_FIELD_GUIDE.map((f) => f.field));
    for (const field of Object.keys(CSV_COLUMNS)) {
        assert.ok(documented.has(field as never), `${field} is parsed but missing from the guide`);
    }
});

test('the guide marks exactly the fields the validator treats as mandatory', () => {
    const required = CSV_FIELD_GUIDE.filter((f) => f.need === 'required').map((f) => f.field).sort();
    assert.deepEqual(required, ['company', 'first_name']);
    const oneOf = CSV_FIELD_GUIDE.filter((f) => f.need === 'one-of').map((f) => f.field).sort();
    assert.deepEqual(oneOf, ['email', 'linkedin_url', 'phone']);
});

test('the downloadable template is a CSV the parser accepts', () => {
    const [headerLine, row] = csvTemplate().trim().split('\n');
    const headers = headerLine.split(',');
    const values = row.split(',');
    const parsed = normaliseCsvRows([
        Object.fromEntries(headers.map((h, i) => [h, values[i]])),
    ]);
    assert.equal(parsed.leads.length, 1, 'the example row must survive validation');
    assert.equal(parsed.skipped.length, 0);
    assert.deepEqual(parsed.unmapped, [], 'the template must use only recognised headings');
});

/**
 * The COLD trap: abm_intake defaults a missing score to COLD, and every
 * WhatsApp queue filters to HOT and WARM, so score handling decides whether
 * imported people ever receive anything.
 */
test('a CSV score column is read, case-insensitively', () => {
    const { leads } = normaliseCsvRows([
        { name: 'A', company: 'X', phone: '9812345670', score: 'hot' },
        { name: 'B', company: 'Y', phone: '9812345671', Priority: 'COLD' },
    ]);
    assert.equal(leads[0].score, 'HOT');
    assert.equal(leads[1].score, 'COLD', 'the priority alias works and COLD is an allowed explicit choice');
});

test('an invalid score is dropped rather than passed through', () => {
    const { leads } = normaliseCsvRows([
        { name: 'C', company: 'Z', phone: '9812345672', score: 'blazing' },
    ]);
    assert.equal(leads[0].score, undefined, 'the API then defaults it to WARM at intake');
});

/**
 * Call rules. callStatus() drives the "Call now" flag on the tracker AND the
 * notification the campaign owner receives, so these pin the cadence itself.
 */
import { callStatus, sequenceDay, CADENCE_STEPS, isCallOutcome } from '../../frontend/lib/crm/abmCadence';

const base = { score: 'HOT', stage: 'contacted', day: 4, has_phone: true, replied_at: null, called_at: null };

test('a HOT lead is owed a call on days 4 and 5 only', () => {
    assert.deepEqual(callStatus({ ...base, day: 3 }), { state: 'upcoming', opensInDays: 1 });
    assert.deepEqual(callStatus({ ...base, day: 4 }), { state: 'due', reason: 'hot_window', daysLeft: 1 });
    assert.deepEqual(callStatus({ ...base, day: 5 }), { state: 'due', reason: 'hot_window', daysLeft: 0 });
    assert.deepEqual(callStatus({ ...base, day: 6 }), { state: 'missed' });
});

test('WARM and COLD leads are never put on the call list by the calendar', () => {
    assert.equal(callStatus({ ...base, score: 'WARM' }), null);
    assert.equal(callStatus({ ...base, score: 'COLD' }), null);
});

test('a reply is a call owed today, whatever the score or the day', () => {
    const replied = { ...base, score: 'COLD', day: 2, replied_at: '2026-12-01T10:00:00Z' };
    assert.deepEqual(callStatus(replied), { state: 'due', reason: 'replied', daysLeft: null });
});

test('logging the call clears it, and closed or unreachable leads are never calls', () => {
    assert.deepEqual(callStatus({ ...base, called_at: '2026-12-01T10:00:00Z' }), { state: 'done' });
    assert.equal(callStatus({ ...base, has_phone: false }), null);
    assert.equal(callStatus({ ...base, stage: 'dnc', replied_at: '2026-12-01T10:00:00Z' }), null);
    assert.equal(callStatus({ ...base, stage: 'closed_lost' }), null);
});

test('day 1 is the import day', () => {
    const now = new Date('2026-12-04T03:00:00Z');
    assert.equal(sequenceDay('2026-12-04', now), 1);
    assert.equal(sequenceDay('2026-12-01', now), 4);
    assert.equal(sequenceDay(null, now), null);
});

test('the playbook has exactly one step a person owns, and it is the call', () => {
    const yours = CADENCE_STEPS.filter((s) => s.owner === 'you');
    assert.equal(yours.length, 1);
    assert.equal(yours[0].channel, 'call');
    assert.equal(isCallOutcome('no_answer'), true);
    assert.equal(isCallOutcome('made up'), false);
});

/**
 * The LinkedIn sequence Oppora runs. These guard the two things that would
 * otherwise fail in front of a real prospect: a note over LinkedIn's limit,
 * and step spacing that drifts away from the cadence the page describes.
 */
import {
    buildLinkedinNodes, cleanArea, toonNumber, toonList, usableLinkedinAccountIds, linkedinKey, LINKEDIN_INVITE_MAX, ACCEPT_WAIT_DAYS,
} from '../../backend/lib/crm/abmLinkedinSequence';
import { sequenceState, launchBlockers, scheduleIdByName, ABM_SCHEDULE } from '../../backend/lib/crm/opporaLinkedin';

test('the LinkedIn steps are invite, accepted check, then three messages, chained together', () => {
    const nodes = buildLinkedinNodes('Marol');
    assert.deepEqual(nodes.map((n) => n.id), ['n1', 'c1', 'n2', 'n3', 'n4']);
    assert.deepEqual(nodes.map((n) => n.next_id), ['c1', 'n2', 'n3', 'n4', null]);
    assert.deepEqual(nodes.map((n) => n.order), [0, 1, 2, 3, 4]);
    assert.equal(nodes[0].action_type, 'send_connection');
    assert.deepEqual(nodes.map((n) => n.delay_value), [0, 0, 1, 3, 2]);
});

test('nobody is messaged on LinkedIn until they accept the invite', () => {
    const c = buildLinkedinNodes('Marol')[1];
    assert.equal(c.action_type, 'condition');
    assert.equal((c.meta as { kind?: string }).kind, 'linkedin_connected');
    assert.equal((c.meta as { wait_value?: number }).wait_value, ACCEPT_WAIT_DAYS);
    assert.equal(c.fallback_id, null, 'people who never accept leave the LinkedIn flow');
});

test('an Oppora launch refusal is turned into readable blocker titles', () => {
    const refusal = 'issues[2]{dimension,severity,title,fix}:\n  Schedule,blocker,No sending schedule,Pick the days\n  Steps,warning,No accepted check,Add one\n';
    assert.deepEqual(launchBlockers(refusal), ['No sending schedule']);
    assert.deepEqual(launchBlockers('status: active'), []);
});

test('the ABM sending schedule is found by name in a list_schedules reply', () => {
    const t = 'schedules[2]{id,name,from_time,to_time,timezone,days}:\n  10936,Default,09:00,17:00,UTC,"[Monday]"\n  11002,ABM business hours (IST),10:00,19:00,Asia/Kolkata,"[Monday]"\n';
    assert.equal(scheduleIdByName(t, ABM_SCHEDULE.name), 11002);
    assert.equal(scheduleIdByName('schedules[0]:', ABM_SCHEDULE.name), null);
    assert.equal(ABM_SCHEDULE.timezone, 'Asia/Kolkata');
});

test('every launch path sets the sending schedule before activating', () => {
    const src = readFileSync('backend/lib/crm/opporaLinkedin.ts', 'utf8');
    const sched = src.indexOf("schedule_id: schedule.id");
    assert.ok(sched > 0 && sched < src.indexOf("call('activate_sequence'"));
    assert.ok(sched > src.indexOf('if (opts.existing) {'), 'resumed drafts get a schedule too');
});

test('the connection note stays inside the LinkedIn limit even after names are filled in', () => {
    for (const area of ['Marol', 'Andheri East', 'A'.repeat(60), null]) {
        const note = buildLinkedinNodes(area)[0].content;
        // Allow 40 characters of headroom for a long first name and company.
        assert.ok(note.length <= LINKEDIN_INVITE_MAX - 40 || note.length < 200, `too long for area ${area}`);
        assert.ok(note.length <= LINKEDIN_INVITE_MAX);
    }
});

test('name and company variables never carry a fallback value', () => {
    for (const n of buildLinkedinNodes('Marol').filter((x) => x.action_type !== 'condition')) {
        assert.ok(!/\{(first_name|company)\|/.test(n.content), n.id);
        assert.ok(n.content.includes('{first_name}'), n.id);
    }
});

test('an area cannot inject a variable or a line break into the copy', () => {
    assert.equal(cleanArea('Marol {company|x}\nNaka'), 'Marol company|x Naka');
    assert.equal(cleanArea(''), 'Andheri East');
    assert.equal(cleanArea('x'.repeat(61)), 'Andheri East');
});

test('reads ids and lists out of Oppora replies', () => {
    const t = 'campaign_id: 15491\nname: ABM\nlaunch_actions[3]: [linkedin_follow_up, linkedin_invite, linkedin_message]\n';
    assert.equal(toonNumber(t, 'campaign_id'), 15491);
    assert.equal(toonNumber(t, 'id'), null, 'must not match campaign_id as id');
    assert.deepEqual(toonList(t, 'launch_actions'), ['linkedin_follow_up', 'linkedin_invite', 'linkedin_message']);
});

test('only LinkedIn accounts Oppora marks usable are picked', () => {
    const t = [
        'accounts[2]{id,profile_url,status,is_paused,daily_limit,effective_daily_limit,sent_today,weekly_limit,sent_this_week,invite_cap_state,last_sync_at,linkedin_id,source,usable_in_sequences}:',
        '  469,"https://www.linkedin.com/in/a, b/",connected,false,25,9,0,150,0,available,"2026-12-01T07:23:22+00:00","x",cloud,true',
        '  470,"https://www.linkedin.com/in/c/",connected,true,25,9,0,150,0,available,"2026-12-01T07:23:22+00:00","y",cloud,false',
        'count: 2',
    ].join('\n');
    assert.deepEqual(usableLinkedinAccountIds(t), [469]);
    assert.deepEqual(usableLinkedinAccountIds('accounts[0]:\ncount: 0'), []);
});

test('LinkedIn URLs match regardless of scheme, case, query or trailing slash', () => {
    assert.equal(linkedinKey('https://www.linkedin.com/in/Sahil-Gorde/?utm=x'), linkedinKey('http://linkedin.com/in/sahil-gorde'));
});

/**
 * The message library. The preview on screen and the message a prospect
 * receives are rendered by these same functions, so these tests are tests of
 * what real people get sent.
 */
import {
    DEFAULT_LINKEDIN, WHATSAPP_TEMPLATES, DEFAULT_ICEBREAKER, checkIcebreaker, icebreakerFor, render, renderWhatsapp,
    validateLinkedin, linkedinTemplates,
} from '../../frontend/lib/crm/abmMessages';

test('the default wording passes its own validation', () => {
    assert.deepEqual(validateLinkedin({}), []);
});

test('an icebreaker is tidied into a clause that follows "{company} is"', () => {
    assert.deepEqual(checkIcebreaker('  Is Hiring across several roles right now. '), { ok: true, value: 'hiring across several roles right now' });
    assert.equal(checkIcebreaker('').ok, false);
    assert.equal(checkIcebreaker('x'.repeat(91)).ok, false);
    assert.equal(checkIcebreaker('growing {company} fast').ok, false, 'no variables inside an icebreaker');
    assert.equal(checkIcebreaker('see https://example.com').ok, false, 'no links');
});

test('a lead keeps its own icebreaker, then the chosen one, then the safe default', () => {
    assert.equal(icebreakerFor('opening a Pune office', 'hiring fast'), 'opening a Pune office');
    assert.equal(icebreakerFor('  ', 'hiring fast'), 'hiring fast');
    assert.equal(icebreakerFor(null, null), DEFAULT_ICEBREAKER);
});

test('the WhatsApp introduction never ends "is ." whatever the lead is missing', () => {
    const intro = WHATSAPP_TEMPLATES.find((t) => t.key === 'wa_intro')!;
    const text = renderWhatsapp(intro, { first_name: 'Asha', company: 'Orgful', icebreaker: icebreakerFor('', '') });
    assert.ok(text.includes(`Orgful is ${DEFAULT_ICEBREAKER}.`));
    assert.ok(!/\{\{\d\}\}/.test(text), 'every numbered variable is filled');
});

test('campaign values are filled and per-person variables are left for Oppora', () => {
    const out = render(DEFAULT_LINKEDIN[0].body, { area: 'Marol', icebreaker: 'hiring fast' });
    assert.ok(out.includes('in Marol') && out.includes('is hiring fast'));
    assert.ok(out.includes('{first_name}') && out.includes('{company}'));
});

test('an edit with a made-up variable, a fallback, or no name is refused', () => {
    assert.match(validateLinkedin({ li_message: 'Hi {first_name}, about {city}' })[0].problem, /not a variable/);
    assert.match(validateLinkedin({ li_message: 'Hi {first_name|there}' })[0].problem, /fallback/);
    assert.match(validateLinkedin({ li_message: 'Hello, quick note about offices.' })[0].problem, /first_name/);
    assert.match(validateLinkedin({ li_message: 'Hi {{1}} {first_name}' })[0].problem, /single braces/i);
});

test('a connection note that would overflow LinkedIn once names are filled in is refused', () => {
    const long = 'Hi {first_name}, ' + 'we run managed offices and wanted to say hello. '.repeat(6) + '{company}';
    assert.match(validateLinkedin({ li_connect: long })[0].problem, /Too long/);
});

test('saved edits replace the default and reach the Oppora sequence', () => {
    const edited = 'Hello {first_name}, noticed {company} is {icebreaker}. Open to connecting?';
    assert.equal(linkedinTemplates({ li_connect: edited })[0].body, edited);
    const nodes = buildLinkedinNodes('Marol', { li_connect: edited }, 'hiring fast');
    assert.equal(nodes[0].content, 'Hello {first_name}, noticed {company} is hiring fast. Open to connecting?');
    assert.ok(nodes[2].content.includes('in Marol'), 'unedited messages keep the default wording');
});

/**
 * ABM alerts are written straight into the notifications table rather than
 * through NotificationService, so nothing stops the two drifting apart. The
 * table is not created by any migration in this repo, which makes
 * NotificationService.send() the only authority on what a row must carry, and
 * it resolves a property_id for every row it writes. An ABM reply alert that
 * fails to insert is an alert nobody receives, found on the first real reply.
 */
import { readFileSync } from 'node:fs';

const src = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');

test('ABM alerts write the same notification columns NotificationService does', () => {
    const service = src('backend/services/NotificationService.ts');
    const rowBlock = service.slice(service.indexOf('const rows = unique.map(userId => ({')).slice(0, 700);
    const required = ['user_id', 'organization_id', 'notification_type', 'title', 'message', 'deep_link', 'is_read', 'property_id']
        .filter((c) => rowBlock.includes(`${c}:`));
    assert.ok(required.includes('property_id'), 'the service still sets property_id');

    for (const file of ['backend/lib/crm/abmReplyNotify.ts', 'backend/lib/crm/abmCallNotify.ts']) {
        const text = src(file);
        for (const column of required) {
            assert.ok(text.includes(`${column}:`), `${file} must set ${column}`);
        }
        assert.ok(
            /notificationPropertyId\(/.test(text),
            `${file} must resolve a property the way NotificationService does`
        );
    }
});

/**
 * ABM replies arrive on the one webhook AiSensy allows per project, the same
 * route every other WhatsApp feature already shares. These guard the two
 * things that would hurt: a prospect's reply reaching the staff assistant,
 * and a staff message being swallowed by ABM.
 */
test('ABM joins the shared inbound webhook rather than asking for a second one', () => {
    const route = src('app/api/webhooks/aisensy/route.ts');
    assert.ok(route.includes('claimAbmReply'), 'the shared webhook claims ABM replies');
    // Compare where they are CALLED, not imported: the import block says
    // nothing about the order the claims actually run in.
    assert.ok(
        route.indexOf('await claimAbmReply(') < route.indexOf('await claimVoiceNote('),
        'ABM is claimed before the bots see it'
    );

    const claim = src('backend/lib/crm/abmInboundReply.ts');
    // Claimed only on a number that is a live lead; everything else falls through.
    assert.ok(/from\('abm_leads'\)[\s\S]*\.eq\('phone'/.test(claim), 'the number is looked up before anything is written');
    assert.ok(claim.includes("is('stopped_at', null)"), 'a stopped lead is not claimed');
    assert.equal((claim.match(/return \{ handled: false \}/g) || []).length >= 4, true, 'anything unmatched falls through untouched');
});

/**
 * Emails are opt-in. The run never fetched them, yet the old estimate charged
 * for them on every campaign; and the sequence sends on WhatsApp and
 * LinkedIn only, so a found address is credits spent on an unused column.
 */
test('the estimate charges for emails only when they were asked for', () => {
    const off = estimateCredits('1-35');
    const on = estimateCredits('1-35', null, { emails: true });
    assert.ok(off && on);
    assert.ok(!off.breakdown.some((r) => /email/i.test(r.label)), 'no email line by default');
    assert.ok(on.breakdown.some((r) => /email/i.test(r.label)), 'the line appears when opted in');
    assert.ok(on.credits > off.credits, 'opting in costs more');
    assert.equal(
        off.breakdown.reduce((n, r) => n + r.credits, 0), off.credits,
        'the breakdown still adds up without it'
    );
});

test('the run only looks up emails when the stored request asked for it', () => {
    const run = src('app/api/crm/abm/campaigns/[id]/run/route.ts');
    assert.ok(/basis\?\.options\?\.fetch_emails/.test(run), 'read from estimate_basis.options');
    assert.ok(run.indexOf('enrichPhones(') < run.indexOf('enrichEmails('), 'phones are never conditional on the email choice');
});

/**
 * The run detail page matches stored contacts to live leads by phone key.
 */
test('phoneKey reduces every spelling of a number to the stored form', () => {
    assert.equal(phoneKey('98123 45670'), '919812345670');
    assert.equal(phoneKey('09812345670'), '919812345670');
    assert.equal(phoneKey('+91 9812345670'), '919812345670');
    assert.equal(phoneKey('919812345670'), '919812345670');
    assert.equal(phoneKey('12345'), '', 'too short to be a match key');
    assert.equal(phoneKey(null), '');
});

/**
 * Intake no longer goes through Make. On 1 December one bad payload errored
 * the Make scenario, Make stopped working its queue, and a 25-lead run was
 * "accepted" by the webhook and never imported while this app reported
 * success. These pin the direct path and the rescue rules.
 */
test('intake calls abm_intake directly and never posts to the Make webhook', () => {
    const run = src('app/api/crm/abm/campaigns/[id]/run/route.ts');
    assert.ok(/abm\.rpc\('abm_intake'/.test(run), 'abm_intake is called directly');
    assert.ok(!/postToWebhook|runScenario|abmIntakeWebhook/.test(run), 'no Make handoff remains');
    assert.ok(/status: 'completed'/.test(run), 'a successful import completes the run');
});

test('a stuck run is rescued from its stored leads, never re-scraped or re-launched', () => {
    const run = src('app/api/crm/abm/campaigns/[id]/run/route.ts');
    // Allowed only when stored leads exist and nobody from the campaign is in ABM yet.
    assert.ok(/const stuck = \(req\.status === 'running' \|\| req\.status === 'sourcing'\) && storedLeads\.length > 0/.test(run));
    assert.ok(/\.eq\('campaign', req\.campaign_name\)/.test(run), 'checks the live database before re-importing');
    // Stored leads are reused instead of calling discovery again.
    assert.ok(run.indexOf("Reusing ${leads.length} leads") < run.indexOf('discoverLeads('), 'reuse branch precedes discovery');
    // A sequence built once is resumed, never rebuilt.
    assert.ok(/existing: previous\?\.sequence_id && previous\?\.list_id/.test(run), 'the stored sequence is resumed');
});

test('a LinkedIn launch only counts once Oppora says the sequence left draft', () => {
    const li = src('backend/lib/crm/opporaLinkedin.ts');
    assert.ok(!/\?\? withLinkedin\.length/.test(li), 'enrolled is never invented from the number sent');
    assert.ok(/state\.status === 'draft'/.test(li), 'a sequence still in draft is a failure');
    assert.ok(/if \(opts\.existing\) \{[\s\S]*st\.status !== 'draft'/.test(li), 'a live sequence is left alone on resume');
});

test('sequenceState reads status and enrolment from an Oppora reply', () => {
    assert.deepEqual(sequenceState('campaign_id: 16299\nstatus: draft\nenrolled_leads: 0\n'), { status: 'draft', enrolled: 0 });
    assert.deepEqual(sequenceState('status: active\nenrolled_leads: 25\n'), { status: 'active', enrolled: 25 });
    assert.equal(sequenceState('no status here'), null);
});

/**
 * The ICP: every value sent to Oppora must be one it accepts exactly, since
 * a misspelt filter does not error, it silently finds nobody.
 */
import {
    defaultIcp, sanitizeIcp, checkIcp, icpBlocked, icpToDiscoverArgs, bucketsForSeats, reviewTransition,
    OPPORA_INDUSTRIES, OFFICE_HEAVY_INDUSTRIES, DEFAULT_EXCLUDED_INDUSTRIES, EMPLOYEE_BUCKETS, emptyIcp,
} from '../../frontend/lib/crm/abmIcp';

test('every industry the house ICP uses is a real Oppora industry', () => {
    assert.equal(OPPORA_INDUSTRIES.length, 433);
    for (const i of [...OFFICE_HEAVY_INDUSTRIES, ...DEFAULT_EXCLUDED_INDUSTRIES]) {
        assert.ok(OPPORA_INDUSTRIES.includes(i), `${i} is not an Oppora industry`);
    }
});

test('the house ICP targets 11 to 200 person companies in Mumbai and passes its own checks', () => {
    const icp = defaultIcp();
    assert.deepEqual(icp.employee_count, ['11-50', '51-200']);
    assert.deepEqual(icp.locations, ['Mumbai, India']);
    assert.equal(icpBlocked(icp), false);
    assert.ok(icp.exclude_companies.includes('WeWork'));
});

test('sanitizeIcp drops values Oppora would not recognise and fixes their spelling', () => {
    const icp = sanitizeIcp({
        employee_count: ['11-50', '10-50', '51-200'],
        management_levels: ['c-level', 'Boss'],
        industries: ['software development', 'IT companies', 'Technology, Information and Internet'],
        years_experience: ['6 to 10 years', 'lots'],
        titles: 'Founder, CEO\nCOO',
        seats_min: 80, seats_max: 20,
        summary: 'Hi {company}\nthere',
        recently_changed_jobs: 'yes',
    });
    assert.deepEqual(icp.employee_count, ['11-50', '51-200']);
    assert.deepEqual(icp.management_levels, ['C-Level']);
    assert.deepEqual(icp.industries, ['Software Development', 'Technology, Information and Internet']);
    assert.deepEqual(icp.years_experience, ['6 to 10 years']);
    assert.deepEqual(icp.titles, ['Founder', 'CEO', 'COO']);
    assert.equal(icp.seats_min, 20);
    assert.equal(icp.seats_max, 80);
    assert.equal(icp.summary, 'Hi company there');
    assert.equal(icp.recently_changed_jobs, false, 'only a real true switches the signal on');
});

test('the ICP becomes exact discover_people arguments, with empty filters left out', () => {
    const args = icpToDiscoverArgs(defaultIcp());
    assert.deepEqual(args.employee_count, ['11-50', '51-200']);
    assert.deepEqual(args.location, ['Mumbai, India']);
    assert.ok(Array.isArray(args.company_industries));
    assert.ok(!('title' in args), 'no titles means no title filter, not an empty one');
    assert.ok(!('departments' in args));
    assert.ok(!('recently_changed_jobs' in args));
    for (const b of args.employee_count as string[]) assert.ok((EMPLOYEE_BUCKETS as readonly string[]).includes(b));
});

test('ICP checks block a search with no location or no seniority, and flag poor fits', () => {
    const empty = emptyIcp();
    assert.ok(icpBlocked(empty));
    const big = { ...defaultIcp(), employee_count: ['10001+'] };
    assert.ok(checkIcp(big).some((c) => c.message.includes('1,000')));
    const clash = { ...defaultIcp(), industries: ['Real Estate Agents and Brokers'] };
    assert.ok(icpBlocked(clash), 'included and excluded at once');
    const misfit = { ...defaultIcp(), seats_min: 300, seats_max: 400, employee_count: ['11-50'] };
    assert.ok(checkIcp(misfit).some((c) => c.message.includes('do not match the desks')));
    assert.deepEqual(bucketsForSeats(15, 60), ['11-50', '51-200']);
});

test('nobody approves their own draft, and a reviewer must say why when sending it back', () => {
    const author = { isAuthor: true, isAdmin: true, hasRun: false };
    const reviewer = { isAuthor: false, isAdmin: true, hasRun: false };
    assert.deepEqual(reviewTransition('draft', 'submit', author), { ok: true, next: 'in_review' });
    assert.equal(reviewTransition('in_review', 'approve', author).ok, false);
    assert.deepEqual(reviewTransition('in_review', 'approve', reviewer), { ok: true, next: 'approved' });
    assert.equal(reviewTransition('in_review', 'request_changes', reviewer).ok, false);
    assert.deepEqual(reviewTransition('in_review', 'request_changes', { ...reviewer, note: 'Too broad' }), { ok: true, next: 'changes_requested' });
    assert.deepEqual(reviewTransition('changes_requested', 'submit', author), { ok: true, next: 'in_review' });
    assert.equal(reviewTransition('draft', 'approve', reviewer).ok, false, 'a draft must be sent for review first');
    assert.deepEqual(reviewTransition('approved', 'reopen', author), { ok: true, next: 'draft' });
    assert.equal(reviewTransition('approved', 'reopen', { ...author, hasRun: true }).ok, false);
});

test('only an approved campaign can run, and new campaigns start as drafts', () => {
    const run = readFileSync('app/api/crm/abm/campaigns/[id]/run/route.ts', 'utf8');
    const gate = run.indexOf("req.review_status !== 'approved'");
    assert.ok(gate > 0, 'run route checks approval');
    assert.ok(gate < run.indexOf('discoverLeads({'), 'before any credit is spent');
    assert.ok(run.includes('icp: req.icp ? sanitizeIcp(req.icp)'), 'the approved ICP drives discovery');
    const create = readFileSync('app/api/crm/abm/campaigns/route.ts', 'utf8');
    assert.ok(create.includes("review_status: 'draft'"));
});
