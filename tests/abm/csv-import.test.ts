import test from 'node:test';
import assert from 'node:assert/strict';
import {
    normaliseCsvRows,
    estimateCredits,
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
