import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseTabularExpenseText, guessCategory, resolveCostMapping, applyExcelGridPaste } from '../../frontend/components/reimbursements/types';

describe('reimbursements CSV/Excel parser', () => {
    const categories = ['Travel', 'Food', 'Stay', 'Laundry', 'Site Purchase', 'Misc'];

    it('parses bank/card CSV with metadata header and skips Credit rows', () => {
        const csv = [
            'Transaction History,,,,,Statement Summary,',
            'Date,Description,Type,Amount Spent (Rs.),Payment Mode,,',
            '2026-08-24,Paid to JARINA BANO - TRAVEL AIRPORT TO HOME,Debit,1639,UPI,,',
            '2026-08-23,Swiggy BENGALURU IND (2 PAX) DINNER,Debit,216,Card,,',
            '2026-08-10,SWIGGY FOOD BANGALORE IND,Credit,55.00,Card,,',
            ',,,1855,,,',
        ].join('\n');

        const rows = parseTabularExpenseText(csv, categories);
        assert.equal(rows.length, 2);
        assert.equal(rows[0].expense_date, '2026-08-24');
        assert.equal(rows[0].amount, 1639);
        assert.equal(rows[0].payment_mode, 'UPI');
        assert.equal(rows[0].category, 'Travel');

        assert.equal(rows[1].expense_date, '2026-08-23');
        assert.equal(rows[1].amount, 216);
        assert.equal(rows[1].payment_mode, 'Card');
        assert.equal(rows[1].category, 'Food');
    });

    it('guesses Stay and Laundry categories', () => {
        assert.equal(guessCategory('MAKEMYTRIP INDIA PVT STAY', categories), 'Stay');
        assert.equal(guessCategory('Paid to FAST N FRESH LAUNDRY', categories), 'Laundry');
    });

    it('resolves exact property cost mapping before category wildcard', () => {
        const rules = [
            { id: '1', category: 'Travel', property_name: '', cost_center: 'CC-CORP', gl_code: '5100' },
            { id: '2', category: 'Travel', property_name: 'Skymark', cost_center: 'CC-SKY', gl_code: '5101' },
        ];
        assert.deepEqual(resolveCostMapping('Travel', 'Skymark', rules), { cost_center: 'CC-SKY', gl_code: '5101' });
        assert.deepEqual(resolveCostMapping('Travel', 'Other Site', rules), { cost_center: 'CC-CORP', gl_code: '5100' });
        assert.deepEqual(resolveCostMapping('Food', 'Skymark', rules), { cost_center: null, gl_code: null });
    });

    it('pastes column-wise and row-wise Excel data smoothly and auto-adds rows', () => {
        const blank = () => ({
            expense_date: '2026-12-03',
            category: 'Travel',
            description: '',
            property_name: '',
            payment_mode: 'UPI',
            amount: '',
            custom_fields: {},
        });
        const colKeys = ['expense_date', 'category', 'description', 'property_name', 'payment_mode', 'amount'];

        // Column-wise paste into description (3 lines)
        const afterCol = applyExcelGridPaste([blank()], 0, colKeys, 2, 'Cab to airport\nLunch\nHotel', blank);
        assert.equal(afterCol.length, 3);
        assert.equal(afterCol[0].description, 'Cab to airport');
        assert.equal(afterCol[1].description, 'Lunch');
        assert.equal(afterCol[2].description, 'Hotel');

        // Row-wise + multi-column paste starting at date
        const afterGrid = applyExcelGridPaste(
            [blank()],
            0,
            colKeys,
            0,
            '24-08-2026\tTravel\tFlight DEL-MUM\tSkymark\tCard\t₹6,888',
            blank,
        );
        assert.equal(afterGrid[0].expense_date, '2026-08-24');
        assert.equal(afterGrid[0].description, 'Flight DEL-MUM');
        assert.equal(afterGrid[0].amount, 6888);
    });
});
