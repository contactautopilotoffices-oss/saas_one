import * as XLSX from 'xlsx';

/**
 * Owner 2026-12-15: an Excel file over the upload limit is usually formatting, pictures and drawings, not data. The
 * browser rewrites it as a plain workbook (every tab, row, value and number format kept, so dates still read as
 * dates) before uploading. Returns the new bytes, or null when the file cannot be read as a workbook.
 */
export function shrinkWorkbook(bytes: ArrayBuffer | Uint8Array): Uint8Array | null {
    try {
        const book = XLSX.read(bytes, { type: 'array', cellNF: true, cellStyles: false, cellDates: false });
        const out = XLSX.write(book, { type: 'array', bookType: 'xlsx', bookSST: true, compression: true }) as ArrayBuffer;
        return new Uint8Array(out);
    } catch {
        return null;
    }
}
