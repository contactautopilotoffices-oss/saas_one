import assert from 'node:assert/strict';
import { it } from 'node:test';
import { documentSchema, fillLetter, letterTemplate, salaryRows } from '../../backend/lib/candidates/final-offer-document';

it('fills the sample letter from the offer and preserves unanswered fields for HR', () => {
    const result = fillLetter(letterTemplate, { candidate_name:'Test Candidate', role:'Engineer', location:'Mumbai' });
    assert.match(result.body,/Dear Test Candidate/);
    assert.match(result.body,/\{\{joining_date\}\}/);
    assert.match(letterTemplate.body,/\{\{candidate_name\}\}/);
    assert.equal(documentSchema.safeParse({...result,signature:'https://example.test/signature.png'}).success,false);
});

it('fills monthly and annual salary cells using the units stored by each calculator', () => {
    const snapshot = {'CTC calculator snapshot':1,'Basic pay':11632,'Medical insurance':4896,'Employer PF':24600};
    const rows = salaryRows(snapshot,169080);
    assert.match(rows,/Basic Salary \| 11,632 \| 1,39,584/);
    assert.match(rows,/Group Mediclaim \(Employer\) \| 408 \| 4,896/);
    assert.match(rows,/Total Employer Contributions \| 2,050 \| 24,600/);
    assert.match(rows,/GRAND TOTAL CTC \| 14,090 \| 1,69,080/);
    const older = salaryRows({'Base':12000,'Insurance':6000,'Other':25},150000,{earnings:['Base'],deductions:[],benefits:['Insurance']});
    assert.match(older,/Base \| 12,000 \| 1,44,000/);
    assert.match(older,/Insurance \| 500 \| 6,000/);
    assert.match(older,/Other \(recorded: 25\) \| \{\{monthly_amount\}\}/);
});
