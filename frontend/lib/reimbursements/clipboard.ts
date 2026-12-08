import Papa from 'papaparse';
import { categories, type Expense, type PropertyOption } from './monthly';

export const expenseColumns = ['Date', 'Expense', 'Category', 'Amount (₹)', 'Property', 'Notes', 'Receipt URL'];

export function copyExpenses(rows: Expense[], properties: PropertyOption[]) {
    return Papa.unparse([expenseColumns, ...rows.map(row => {
        const property = properties.find(option => option.id === row.property_id);
        return [row.expense_date, row.title, categories[row.category], row.amount,
            property?.code || property?.name || row.property_id || '', row.description, row.receipt_url];
    })], { delimiter: '\t', escapeFormulae: true });
}

export function pasteExpenses(text: string, properties: PropertyOption[]): Expense[] {
    const { data, errors } = Papa.parse<string[]>(text, { delimiter: '\t', skipEmptyLines: 'greedy' });
    if (errors.length) throw new Error('The copied cells could not be read. Copy the cells from Excel and paste again.');
    const hasHeader = data[0]?.[0]?.trim().toLowerCase() === 'date' && data[0]?.[1]?.trim().toLowerCase() === 'expense';
    return (hasHeader ? data.slice(1) : data).map((cells, i) => {
        const rowError = (message: string) => new Error(`Pasted row ${i + 1}: ${message}`);
        if (cells.length < 4 || cells.length > expenseColumns.length) throw rowError('Use the displayed column order.');
        const [date, title, categoryText, amount, propertyText = '', description = '', receipt_url = ''] = cells.map(cell => cell.trim());
        const category = Object.entries(categories).find(([key, label]) =>
            [key, label.toLowerCase()].includes(categoryText.toLowerCase()))?.[0] as Expense['category'] | undefined;
        if (categoryText && !category) throw rowError('Choose a category from the sheet.');
        const matches = properties.filter(property => [property.id, property.name, property.code].some(value =>
            value?.toLowerCase() === propertyText.toLowerCase()));
        if (propertyText && matches.length !== 1) throw rowError('Use a unique property name or code from the sheet.');
        const localDate = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(date);
        const expense_date = localDate ? `${localDate[3]}-${localDate[2].padStart(2, '0')}-${localDate[1].padStart(2, '0')}` : date;
        const currency = amount.replace(/^₹\s*/, '');
        const normalizedAmount = /^\d{1,3}(,\d{3})+(\.\d{1,2})?$|^\d{1,2}(,\d{2})*,\d{3}(\.\d{1,2})?$/.test(currency)
            ? currency.replaceAll(',', '') : currency;
        return { expense_date, title, category: category ?? 'other', amount: normalizedAmount,
            property_id: matches[0]?.id ?? null, description, receipt_url };
    });
}
