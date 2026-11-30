import test from 'node:test';
import assert from 'node:assert/strict';
import {
    normaliseCsvRows,
    estimateCredits,
    findBand,
    OUTREACH_BANDS,
} from '../../frontend/lib/crm/abmOutreach.ts';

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
