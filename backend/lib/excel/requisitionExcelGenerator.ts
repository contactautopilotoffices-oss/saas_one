import ExcelJS from 'exceljs';

export interface RequisitionItemData {
    id?: string;
    category: string; // 'HK' | 'Beverages' | 'Technical' | 'General'
    name: string;
    brand?: string;
    details?: string; // color, size
    requested_qty: number;
    available_stock_qty: number;
    unit: string;
    unit_price?: number;
    total_price?: number;
    remarks?: string;
}

export interface RequisitionExportData {
    propertyName: string;
    propertyLocation?: string;
    requesterName: string;
    requesterPhone?: string;
    dateFormatted: string; // DD/MM/YYYY
    monthName: string;
    monthIndex: number;
    year: number;
    floorTag?: string;
    siteNotes?: string;
    items: RequisitionItemData[];
    vendorName?: string;
    vendorQuotedAmount?: number;
    status?: string;
    totalEstimatedAmount?: number;
    budgetLimit?: number;
    isOverBudget?: boolean;
    overBudgetAmount?: number;
    hkBudget?: number;
    beverageBudget?: number;
    totalBudget?: number;
}

export interface MultiPropertyExportData {
    organizationName?: string;
    monthName: string;
    monthIndex: number;
    year: number;
    exportedBy?: string;
    propertiesData: RequisitionExportData[];
}

// Exact Color Scheme from the provided template photos
const COLORS = {
    PRODUCT_HEADER: '00A2ED', // Cyan / Sky Blue
    PRODUCT_CELL: '00A2ED',
    BRAND_HEADER: '48C774',   // Light Green
    BRAND_CELL: '48C774',
    DETAILS_HEADER: 'FFFF00', // Yellow
    DETAILS_CELL: 'FFFF00',
    UOM_HEADER: 'FFCCBC',     // Peach / Light Orange
    UOM_CELL: 'FFCCBC',
    GRAY_HEADER: 'E2E8F0',    // Light Gray for numbering
    SECTION_HEADER: 'D1D5DB', // Section divider
    DARK_HEADER: '1E293B',
    BORDER: 'D1D5DB',
    EMERALD_HEADER: '059669',
    LIGHT_EMERALD: 'ECFDF5',
    LIGHT_ROSE: 'FFE4E6',
    ROSE_TEXT: 'BE123C',
};

/**
 * Sanitizes and generates a unique, valid Excel sheet name (max 31 chars, no forbidden chars).
 */
export function sanitizeExcelSheetName(name: string, index: number, usedNames: Set<string>): string {
    let clean = (name || `Site ${index + 1}`)
        .replace(/[/\\?*:[\]]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();

    if (clean.length > 28) {
        clean = clean.substring(0, 28).trim();
    }
    if (!clean) clean = `Site ${index + 1}`;

    let uniqueName = clean;
    let counter = 2;
    while (usedNames.has(uniqueName.toLowerCase())) {
        const suffix = ` (${counter})`;
        const maxBaseLen = 31 - suffix.length;
        uniqueName = `${clean.substring(0, maxBaseLen)}${suffix}`;
        counter++;
    }
    usedNames.add(uniqueName.toLowerCase());
    return uniqueName;
}

/**
 * Populates a single worksheet with the complete dual-table requisition format for a property.
 */
export function populateRequisitionWorksheet(worksheet: ExcelJS.Worksheet, data: RequisitionExportData) {
    // Setup column widths
    worksheet.columns = [
        { key: 'colA', width: 6 },   // #
        { key: 'colB', width: 28 },  // Product Name/Type
        { key: 'colC', width: 22 },  // Specific Brand if any
        { key: 'colD', width: 22 },  // Color, Size
        { key: 'colE', width: 10 },  // Qty
        { key: 'colF', width: 10 },  // UOM
        { key: 'colG', width: 14 },  // Total (₹)
        { key: 'colH', width: 4 },   // Spacer
        { key: 'colI', width: 6 },   // #
        { key: 'colJ', width: 28 },  // Product Name/Type
        { key: 'colK', width: 22 },  // Specific Brand if any
        { key: 'colL', width: 22 },  // Color, Size
        { key: 'colM', width: 10 },  // Qty
        { key: 'colN', width: 10 },  // UOM
        { key: 'colO', width: 14 },  // Total (₹)
    ];

    let currentRow = 1;

    // 1. Top Meta Info (Left Block)
    const placeTitle = data.floorTag && data.floorTag !== 'All Floors'
        ? `${data.propertyName} (${data.floorTag})`
        : (data.propertyLocation || data.propertyName);

    worksheet.getCell(`A${currentRow}`).value = `Place: ${placeTitle}`;
    worksheet.getCell(`A${currentRow}`).font = { name: 'Calibri', size: 11, bold: true };
    currentRow++;

    worksheet.getCell(`A${currentRow}`).value = `Date: ${data.dateFormatted}`;
    worksheet.getCell(`A${currentRow}`).font = { name: 'Calibri', size: 10 };
    currentRow++;

    worksheet.getCell(`A${currentRow}`).value = `Signed: ${data.requesterName || 'Site Property Admin'}`;
    worksheet.getCell(`A${currentRow}`).font = { name: 'Calibri', size: 10 };
    currentRow++;

    worksheet.getCell(`A${currentRow}`).value = `Mobile#: ${data.requesterPhone || 'N/A'}`;
    worksheet.getCell(`A${currentRow}`).font = { name: 'Calibri', size: 10 };

    if (data.status) {
        worksheet.getCell(`D${currentRow - 2}`).value = `Status: ${(data.status || '').toUpperCase()}`;
        worksheet.getCell(`D${currentRow - 2}`).font = { name: 'Calibri', size: 10, bold: true };
    }

    if (data.budgetLimit && data.budgetLimit > 0) {
        worksheet.getCell(`D${currentRow - 1}`).value = `Monthly Budget: ₹${data.budgetLimit.toLocaleString('en-IN')}`;
        worksheet.getCell(`D${currentRow - 1}`).font = { name: 'Calibri', size: 10, bold: true };
        if (data.isOverBudget && data.overBudgetAmount && data.overBudgetAmount > 0) {
            worksheet.getCell(`D${currentRow}`).value = `⚠️ OVER BUDGET BY: ₹${data.overBudgetAmount.toLocaleString('en-IN')}`;
            worksheet.getCell(`D${currentRow}`).font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FFBE123C' } };
        }
    }

    currentRow += 2;

    // 2. Color Legend Guide (Matching Photo 1)
    const legendRow = currentRow;
    worksheet.mergeCells(`A${legendRow}:A${legendRow}`);
    worksheet.getCell(`A${legendRow}`).value = 'Headings';
    worksheet.getCell(`A${legendRow}`).font = { bold: true, size: 10 };
    worksheet.getCell(`B${legendRow}`).value = 'Description';
    worksheet.getCell(`B${legendRow}`).font = { bold: true, size: 10 };
    worksheet.mergeCells(`C${legendRow}:D${legendRow}`);
    worksheet.getCell(`C${legendRow}`).value = 'Example';
    worksheet.getCell(`C${legendRow}`).font = { bold: true, size: 10 };

    const legendItems = [
        { heading: 'Product', desc: 'Item name', example: '', color: COLORS.PRODUCT_CELL },
        { heading: 'Brand', desc: 'Company Name', example: '(JK, Kangaroo, Flair, Doms, Camlin, Kores, etc.)', color: COLORS.BRAND_CELL },
        { heading: 'Details', desc: 'Color, Size, Unit', example: '(Yellow, 25mm, White, etc.)', color: COLORS.DETAILS_CELL },
        { heading: 'UOM', desc: 'Unit of Measurement', example: '(box, pkt, pcs, nos, ltr, can, bottle, jar)', color: COLORS.UOM_CELL },
    ];

    legendItems.forEach((item, idx) => {
        const row = legendRow + 1 + idx;
        worksheet.getCell(`A${row}`).value = item.heading;
        worksheet.getCell(`A${row}`).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: `FF${item.color}` } };
        worksheet.getCell(`A${row}`).font = { bold: true, size: 9 };
        worksheet.getCell(`B${row}`).value = item.desc;
        worksheet.getCell(`B${row}`).font = { size: 9 };
        worksheet.mergeCells(`C${row}:D${row}`);
        worksheet.getCell(`C${row}`).value = item.example;
        worksheet.getCell(`C${row}`).font = { size: 9, italic: true };
    });

    currentRow = legendRow + 1 + legendItems.length + 2;

    // 3. Requisition Header Statement (Matching Photo)
    worksheet.getCell(`A${currentRow}`).value = `Name: ${data.requesterName || 'Property Admin'}`;
    worksheet.getCell(`A${currentRow}`).font = { bold: true, size: 10 };
    worksheet.getCell(`D${currentRow}`).value = `Date: ${data.dateFormatted}`;
    worksheet.getCell(`D${currentRow}`).font = { bold: true, size: 10 };
    currentRow++;

    worksheet.getCell(`A${currentRow}`).value = `Center: ${data.propertyName}${data.floorTag && data.floorTag !== 'All Floors' ? ` - ${data.floorTag}` : ''}`;
    worksheet.getCell(`A${currentRow}`).font = { bold: true, size: 10 };
    currentRow++;

    worksheet.getCell(`A${currentRow}`).value = `Sub: Requisition of Material for above specified center`;
    worksheet.getCell(`A${currentRow}`).font = { bold: true, size: 10 };
    currentRow += 2;

    worksheet.getCell(`A${currentRow}`).value = `We require the below material for the month of 1/${data.monthIndex}/${data.year}`;
    worksheet.getCell(`A${currentRow}`).font = { bold: true, size: 11, italic: true };
    currentRow += 2;

    // 4. Split Items by Category
    const items = data.items || [];

    const isTissueItem = (item: RequisitionItemData) => {
        const cat = (item.category || '').toLowerCase();
        const name = (item.name || '').toLowerCase();
        return cat.includes('tissue') || cat.includes('paper') || cat.includes('stationery') ||
               name.includes('tissue') || name.includes('m fold') || name.includes('m-fold') ||
               name.includes('mfold') || name.includes('toilet roll') || name.includes('table top') ||
               name.includes('napkin') || name.includes('roll') || name.includes('c-fold') ||
               name.includes('paper product') || name.includes('dispenser tissue');
    };

    const isBeverageItem = (item: RequisitionItemData) => {
        const cat = (item.category || '').toLowerCase();
        const name = (item.name || '').toLowerCase();
        return cat.includes('bev') || cat.includes('tea') || cat.includes('coffee') || cat.includes('ccd') || cat.includes('pantry') ||
               name.includes('tea') || name.includes('coffee') || name.includes('milk') || name.includes('sugar') ||
               name.includes('cup') || name.includes('pre mix') || name.includes('premix') || name.includes('ccd') ||
               name.includes('beverage') || name.includes('lemon per cup') || name.includes('squeeze bottle');
    };

    const tissueItems = items.filter(isTissueItem);
    const beverageItems = items.filter(i => !isTissueItem(i) && isBeverageItem(i));
    const hkMaterialsItems = items.filter(i => !isTissueItem(i) && !isBeverageItem(i));

    const renderCategorySection = (title: string, itemsList: RequisitionItemData[]) => {
        if (itemsList.length === 0) return;

        // Category Banner
        const catRow = currentRow;
        worksheet.mergeCells(`A${catRow}:G${catRow}`);
        worksheet.getCell(`A${catRow}`).value = `Requisition Format - ${title}`;
        worksheet.getCell(`A${catRow}`).font = { bold: true, size: 11 };
        worksheet.getCell(`A${catRow}`).alignment = { horizontal: 'center' };
        worksheet.getCell(`A${catRow}`).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE2E8F0' } };

        worksheet.mergeCells(`I${catRow}:O${catRow}`);
        worksheet.getCell(`I${catRow}`).value = `List of available Stock at the center`;
        worksheet.getCell(`I${catRow}`).font = { bold: true, size: 11 };
        worksheet.getCell(`I${catRow}`).alignment = { horizontal: 'center' };
        worksheet.getCell(`I${catRow}`).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE2E8F0' } };

        currentRow++;

        // Table Column Headers
        const headerRow = currentRow;
        
        // Left Table Headers (Requisition)
        worksheet.getCell(`A${headerRow}`).value = '#';
        worksheet.getCell(`B${headerRow}`).value = 'Product Name/Type';
        worksheet.getCell(`C${headerRow}`).value = 'Specific Brand if any';
        worksheet.getCell(`D${headerRow}`).value = 'Color, Size';
        worksheet.getCell(`E${headerRow}`).value = 'Qty';
        worksheet.getCell(`F${headerRow}`).value = 'UOM';
        worksheet.getCell(`G${headerRow}`).value = 'Total';

        // Right Table Headers (Available Stock)
        worksheet.getCell(`I${headerRow}`).value = '#';
        worksheet.getCell(`J${headerRow}`).value = 'Product Name/Type';
        worksheet.getCell(`K${headerRow}`).value = 'Specific Brand if any';
        worksheet.getCell(`L${headerRow}`).value = 'Color, Size';
        worksheet.getCell(`M${headerRow}`).value = 'Qty';
        worksheet.getCell(`N${headerRow}`).value = 'UOM';
        worksheet.getCell(`O${headerRow}`).value = 'Total';

        // Apply Colors to Headers
        const applyHeaderStyle = (cellRef: string, colorHex: string) => {
            const cell = worksheet.getCell(cellRef);
            cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: `FF${colorHex}` } };
            cell.font = { bold: true, size: 9 };
            cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
            cell.border = {
                top: { style: 'thin' },
                left: { style: 'thin' },
                bottom: { style: 'thin' },
                right: { style: 'thin' }
            };
        };

        // Left headers
        applyHeaderStyle(`A${headerRow}`, COLORS.GRAY_HEADER);
        applyHeaderStyle(`B${headerRow}`, COLORS.PRODUCT_HEADER);
        applyHeaderStyle(`C${headerRow}`, COLORS.BRAND_HEADER);
        applyHeaderStyle(`D${headerRow}`, COLORS.DETAILS_HEADER);
        applyHeaderStyle(`E${headerRow}`, COLORS.GRAY_HEADER);
        applyHeaderStyle(`F${headerRow}`, COLORS.UOM_HEADER);
        applyHeaderStyle(`G${headerRow}`, COLORS.GRAY_HEADER);

        // Right headers
        applyHeaderStyle(`I${headerRow}`, COLORS.GRAY_HEADER);
        applyHeaderStyle(`J${headerRow}`, COLORS.PRODUCT_HEADER);
        applyHeaderStyle(`K${headerRow}`, COLORS.BRAND_HEADER);
        applyHeaderStyle(`L${headerRow}`, COLORS.DETAILS_HEADER);
        applyHeaderStyle(`M${headerRow}`, COLORS.GRAY_HEADER);
        applyHeaderStyle(`N${headerRow}`, COLORS.UOM_HEADER);
        applyHeaderStyle(`O${headerRow}`, COLORS.GRAY_HEADER);

        currentRow++;

        // Render Data Rows
        itemsList.forEach((item, index) => {
            const rowIdx = currentRow;
            const unitPrice = Number(item.unit_price) || 0;
            const reqQty = Number(item.requested_qty) || 0;
            const totalReq = reqQty * unitPrice;
            const stockQty = Number(item.available_stock_qty) || 0;
            const totalStock = stockQty * unitPrice;
            
            // Left Table (Requested)
            worksheet.getCell(`A${rowIdx}`).value = index + 1;
            worksheet.getCell(`B${rowIdx}`).value = item.name;
            worksheet.getCell(`C${rowIdx}`).value = item.brand || 'NA';
            worksheet.getCell(`D${rowIdx}`).value = item.details || '';
            worksheet.getCell(`E${rowIdx}`).value = reqQty;
            worksheet.getCell(`F${rowIdx}`).value = item.unit || 'pcs';
            worksheet.getCell(`G${rowIdx}`).value = unitPrice > 0 ? { formula: `E${rowIdx}*${unitPrice}`, result: totalReq } : totalReq;
            worksheet.getCell(`G${rowIdx}`).numFmt = '₹#,##0.00';

            // Right Table (Stock)
            worksheet.getCell(`I${rowIdx}`).value = index + 1;
            worksheet.getCell(`J${rowIdx}`).value = item.name;
            worksheet.getCell(`K${rowIdx}`).value = item.brand || 'NA';
            worksheet.getCell(`L${rowIdx}`).value = item.details || '';
            worksheet.getCell(`M${rowIdx}`).value = stockQty;
            worksheet.getCell(`N${rowIdx}`).value = item.unit || 'pcs';
            worksheet.getCell(`O${rowIdx}`).value = unitPrice > 0 ? { formula: `M${rowIdx}*${unitPrice}`, result: totalStock } : totalStock;
            worksheet.getCell(`O${rowIdx}`).numFmt = '₹#,##0.00';

            // Cell styling
            const cells = [
                `A${rowIdx}`, `B${rowIdx}`, `C${rowIdx}`, `D${rowIdx}`, `E${rowIdx}`, `F${rowIdx}`, `G${rowIdx}`,
                `I${rowIdx}`, `J${rowIdx}`, `K${rowIdx}`, `L${rowIdx}`, `M${rowIdx}`, `N${rowIdx}`, `O${rowIdx}`
            ];

            cells.forEach(c => {
                const cell = worksheet.getCell(c);
                cell.font = { size: 9 };
                cell.border = {
                    top: { style: 'thin', color: { argb: 'FFE2E8F0' } },
                    left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
                    bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
                    right: { style: 'thin', color: { argb: 'FFE2E8F0' } }
                };
            });

            // Column Color fills for cells (Matching Photo visual look)
            worksheet.getCell(`B${rowIdx}`).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: `FF${COLORS.PRODUCT_CELL}` } };
            worksheet.getCell(`C${rowIdx}`).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: `FF${COLORS.BRAND_CELL}` } };
            worksheet.getCell(`D${rowIdx}`).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: `FF${COLORS.DETAILS_CELL}` } };
            worksheet.getCell(`F${rowIdx}`).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: `FF${COLORS.UOM_CELL}` } };

            worksheet.getCell(`J${rowIdx}`).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: `FF${COLORS.PRODUCT_CELL}` } };
            worksheet.getCell(`K${rowIdx}`).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: `FF${COLORS.BRAND_CELL}` } };
            worksheet.getCell(`L${rowIdx}`).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: `FF${COLORS.DETAILS_CELL}` } };
            worksheet.getCell(`N${rowIdx}`).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: `FF${COLORS.UOM_CELL}` } };

            worksheet.getCell(`A${rowIdx}`).alignment = { horizontal: 'center' };
            worksheet.getCell(`E${rowIdx}`).alignment = { horizontal: 'right' };
            worksheet.getCell(`F${rowIdx}`).alignment = { horizontal: 'center' };
            worksheet.getCell(`G${rowIdx}`).alignment = { horizontal: 'right' };
            worksheet.getCell(`I${rowIdx}`).alignment = { horizontal: 'center' };
            worksheet.getCell(`M${rowIdx}`).alignment = { horizontal: 'right' };
            worksheet.getCell(`N${rowIdx}`).alignment = { horizontal: 'center' };
            worksheet.getCell(`O${rowIdx}`).alignment = { horizontal: 'right' };

            currentRow++;
        });

        currentRow += 2; // Gap between sections
    };

    // Render Tissues Section (Table 1)
    if (tissueItems.length > 0) {
        renderCategorySection('Tissues', tissueItems);
    }

    // Render Beverages Section (Table 2)
    if (beverageItems.length > 0) {
        renderCategorySection('CCD (Tea/Coffee) / Beverages', beverageItems);
    }

    // Render HK Materials Section (Table 3 - Spares part renamed as HK Materials)
    if (hkMaterialsItems.length > 0) {
        renderCategorySection('HK Materials', hkMaterialsItems);
    }

    // If total items is empty, render default template rows
    if (items.length === 0) {
        renderCategorySection('Tissues', [
            { category: 'Tissues', name: 'M Fold Tissue', brand: 'NA', details: 'White', requested_qty: 0, available_stock_qty: 0, unit: 'Piece' },
            { category: 'Tissues', name: 'Table Top', brand: 'NA', details: 'White', requested_qty: 0, available_stock_qty: 0, unit: 'Piece' },
            { category: 'Tissues', name: 'Toilet Rolls', brand: 'NA', details: 'White', requested_qty: 0, available_stock_qty: 0, unit: 'Piece' },
        ]);
        renderCategorySection('CCD (Tea/Coffee) / Beverages', [
            { category: 'Beverages', name: 'Milk in litre', brand: 'NA', details: '', requested_qty: 0, available_stock_qty: 0, unit: 'Piece' },
            { category: 'Beverages', name: 'Paper Cups 70ml', brand: 'NA', details: '', requested_qty: 0, available_stock_qty: 0, unit: 'Piece' },
            { category: 'Beverages', name: 'Pre Mix Coffee per cup', brand: 'NA', details: '', requested_qty: 0, available_stock_qty: 0, unit: 'Piece' },
            { category: 'Beverages', name: 'Pre Mix Lemon per cup', brand: 'NA', details: '', requested_qty: 0, available_stock_qty: 0, unit: 'Piece' },
            { category: 'Beverages', name: 'Pre Mix Tea per cup', brand: 'NA', details: '', requested_qty: 0, available_stock_qty: 0, unit: 'Piece' },
        ]);
        renderCategorySection('HK Materials', [
            { category: 'HK Materials', name: '20 Litre Water Bottle', brand: 'NA', details: '', requested_qty: 24, available_stock_qty: 15, unit: 'Piece' },
            { category: 'HK Materials', name: '250 Ml Water Bottle', brand: 'NA', details: '', requested_qty: 2, available_stock_qty: 2, unit: 'Piece' },
            { category: 'HK Materials', name: '500 Ml Water Bottle', brand: 'NA', details: '', requested_qty: 0, available_stock_qty: 2, unit: 'Piece' },
            { category: 'HK Materials', name: 'Air Freshner (R5)', brand: 'NA', details: '', requested_qty: 23, available_stock_qty: 3, unit: 'Piece' },
            { category: 'HK Materials', name: 'Bucket', brand: 'NA', details: '', requested_qty: 0, available_stock_qty: 0, unit: 'Piece' },
            { category: 'HK Materials', name: 'Carpet Spot Cleaning Liquid', brand: 'NA', details: '', requested_qty: 4, available_stock_qty: 0, unit: 'Piece' },
            { category: 'HK Materials', name: 'Ceiling Broom', brand: 'NA', details: '', requested_qty: 0, available_stock_qty: 0, unit: 'Piece' },
            { category: 'HK Materials', name: 'Colour Goli', brand: 'NA', details: '', requested_qty: 0, available_stock_qty: 0, unit: 'Piece' },
        ]);
    }
}

/**
 * Populates the Consolidated Summary Worksheet displaying all properties at a glance.
 */
export function populateSummaryWorksheet(
    worksheet: ExcelJS.Worksheet,
    data: MultiPropertyExportData,
    sheetNameMap: Map<number, string>
) {
    worksheet.columns = [
        { key: 'colA', width: 6 },   // #
        { key: 'colB', width: 28 },  // Property / Site Name
        { key: 'colC', width: 16 },  // Floor / Tag
        { key: 'colD', width: 16 },  // Status
        { key: 'colE', width: 12 },  // HK Items
        { key: 'colF', width: 14 },  // Beverages
        { key: 'colG', width: 12 },  // Total Items
        { key: 'colH', width: 20 },  // Est. Material Cost (₹)
        { key: 'colI', width: 20 },  // Monthly Budget (₹)
        { key: 'colJ', width: 18 },  // Budget Variance (₹)
        { key: 'colK', width: 22 },  // Requested By
        { key: 'colL', width: 16 },  // Contact Phone
        { key: 'colM', width: 24 },  // Worksheet Page Link
    ];

    let currentRow = 1;

    // 1. Report Title Banner
    worksheet.mergeCells(`A${currentRow}:M${currentRow}`);
    const titleCell = worksheet.getCell(`A${currentRow}`);
    titleCell.value = `AUTOPILOT FMS — CONSOLIDATED MONTHLY REQUISITIONS REPORT`;
    titleCell.font = { name: 'Calibri', size: 14, bold: true, color: { argb: 'FFFFFFFF' } };
    titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E293B' } };
    titleCell.alignment = { horizontal: 'center', vertical: 'middle' };
    worksheet.getRow(currentRow).height = 32;
    currentRow++;

    // 2. Subtitle / Metadata
    worksheet.mergeCells(`A${currentRow}:M${currentRow}`);
    const subCell = worksheet.getCell(`A${currentRow}`);
    subCell.value = `Period: ${data.monthName} ${data.year}  |  Organization: ${data.organizationName || 'Autopilot'}  |  Total Properties: ${data.propertiesData.length}  |  Exported: ${new Date().toLocaleDateString('en-GB')}`;
    subCell.font = { name: 'Calibri', size: 10, italic: true, color: { argb: 'FF334155' } };
    subCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };
    subCell.alignment = { horizontal: 'center', vertical: 'middle' };
    worksheet.getRow(currentRow).height = 22;
    currentRow += 2;

    // 3. Table Column Headers
    const headerRow = currentRow;
    const headers = [
        { col: 'A', text: '#' },
        { col: 'B', text: 'Property / Site Name' },
        { col: 'C', text: 'Floor / Location' },
        { col: 'D', text: 'Status' },
        { col: 'E', text: 'Tissues' },
        { col: 'F', text: 'Beverages' },
        { col: 'G', text: 'HK Materials' },
        { col: 'H', text: 'Total Items' },
        { col: 'I', text: 'Est. Total Cost (₹)' },
        { col: 'J', text: 'Monthly Budget (₹)' },
        { col: 'K', text: 'Budget Status' },
        { col: 'L', text: 'Requested By' },
        { col: 'M', text: 'Go to Site Page ➔' },
    ];

    headers.forEach(h => {
        const cell = worksheet.getCell(`${h.col}${headerRow}`);
        cell.value = h.text;
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F766E' } }; // Dark Emerald
        cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
        cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
        cell.border = {
            top: { style: 'thin', color: { argb: 'FFD1D5DB' } },
            left: { style: 'thin', color: { argb: 'FFD1D5DB' } },
            bottom: { style: 'medium', color: { argb: 'FF0F766E' } },
            right: { style: 'thin', color: { argb: 'FFD1D5DB' } },
        };
    });
    worksheet.getRow(headerRow).height = 26;
    currentRow++;

    // 4. Populate Table Rows
    const startDataRow = currentRow;

    data.propertiesData.forEach((prop, idx) => {
        const rowIdx = currentRow;
        const targetSheetName = sheetNameMap.get(idx) || `Site ${idx + 1}`;
        const items = prop.items || [];
        
        const isTissueItem = (item: RequisitionItemData) => {
            const cat = (item.category || '').toLowerCase();
            const name = (item.name || '').toLowerCase();
            return cat.includes('tissue') || cat.includes('paper') || cat.includes('stationery') ||
                   name.includes('tissue') || name.includes('m fold') || name.includes('m-fold') ||
                   name.includes('mfold') || name.includes('toilet roll') || name.includes('table top') ||
                   name.includes('napkin') || name.includes('roll') || name.includes('c-fold');
        };

        const isBeverageItem = (item: RequisitionItemData) => {
            const cat = (item.category || '').toLowerCase();
            const name = (item.name || '').toLowerCase();
            return cat.includes('bev') || cat.includes('tea') || cat.includes('coffee') || cat.includes('ccd') || cat.includes('pantry') ||
                   name.includes('tea') || name.includes('coffee') || name.includes('milk') || name.includes('sugar') ||
                   name.includes('cup') || name.includes('pre mix') || name.includes('premix') || name.includes('ccd');
        };

        const tissueCount = items.filter(isTissueItem).length;
        const bevCount = items.filter(i => !isTissueItem(i) && isBeverageItem(i)).length;
        const hkCount = items.filter(i => !isTissueItem(i) && !isBeverageItem(i)).length;
        const totalCount = items.length;

        const estCost = prop.totalEstimatedAmount || 0;
        const budget = prop.budgetLimit || prop.totalBudget || 0;
        const isOver = prop.isOverBudget || (budget > 0 && estCost > budget);
        const overAmt = isOver ? (estCost - budget) : 0;

        worksheet.getCell(`A${rowIdx}`).value = idx + 1;
        worksheet.getCell(`B${rowIdx}`).value = prop.propertyName;
        worksheet.getCell(`C${rowIdx}`).value = prop.floorTag || 'All Floors';
        worksheet.getCell(`D${rowIdx}`).value = (prop.status || 'Draft').toUpperCase();
        worksheet.getCell(`E${rowIdx}`).value = tissueCount;
        worksheet.getCell(`F${rowIdx}`).value = bevCount;
        worksheet.getCell(`G${rowIdx}`).value = hkCount;
        worksheet.getCell(`H${rowIdx}`).value = totalCount;
        worksheet.getCell(`I${rowIdx}`).value = estCost;
        worksheet.getCell(`J${rowIdx}`).value = budget;
        worksheet.getCell(`K${rowIdx}`).value = isOver && overAmt > 0
            ? `⚠️ Over ₹${overAmt.toLocaleString('en-IN')}`
            : (budget > 0 ? '✓ Within Budget' : 'No Budget Set');
        worksheet.getCell(`L${rowIdx}`).value = prop.requesterName || 'Property Admin';

        // Hyperlink to Property Sheet
        worksheet.getCell(`M${rowIdx}`).value = {
            text: `📄 View ${targetSheetName}`,
            hyperlink: `#'${targetSheetName}'!A1`
        };

        // Alignments & Number formats
        worksheet.getCell(`A${rowIdx}`).alignment = { horizontal: 'center' };
        worksheet.getCell(`C${rowIdx}`).alignment = { horizontal: 'center' };
        worksheet.getCell(`D${rowIdx}`).alignment = { horizontal: 'center' };
        worksheet.getCell(`E${rowIdx}`).alignment = { horizontal: 'right' };
        worksheet.getCell(`F${rowIdx}`).alignment = { horizontal: 'right' };
        worksheet.getCell(`G${rowIdx}`).alignment = { horizontal: 'right' };
        worksheet.getCell(`H${rowIdx}`).alignment = { horizontal: 'right' };
        worksheet.getCell(`I${rowIdx}`).alignment = { horizontal: 'right' };
        worksheet.getCell(`J${rowIdx}`).alignment = { horizontal: 'right' };
        worksheet.getCell(`K${rowIdx}`).alignment = { horizontal: 'center' };
        worksheet.getCell(`M${rowIdx}`).alignment = { horizontal: 'center' };

        worksheet.getCell(`I${rowIdx}`).numFmt = '₹#,##0.00';
        worksheet.getCell(`J${rowIdx}`).numFmt = '₹#,##0.00';

        // Row background & styling
        const isZebra = idx % 2 === 1;
        const rowBg = isOver
            ? 'FFFFF1F2' // Light Rose
            : (isZebra ? 'FFF8FAFC' : 'FFFFFFFF');

        ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'M'].forEach(c => {
            const cell = worksheet.getCell(`${c}${rowIdx}`);
            cell.font = { name: 'Calibri', size: 9.5 };
            cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: rowBg } };
            cell.border = {
                top: { style: 'thin', color: { argb: 'FFE2E8F0' } },
                left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
                bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
                right: { style: 'thin', color: { argb: 'FFE2E8F0' } }
            };
        });

        if (isOver) {
            worksheet.getCell(`J${rowIdx}`).font = { name: 'Calibri', size: 9.5, bold: true, color: { argb: 'FFBE123C' } };
        }
        worksheet.getCell(`M${rowIdx}`).font = { name: 'Calibri', size: 9.5, color: { argb: 'FF0284C7' }, underline: true };

        currentRow++;
    });

    const endDataRow = currentRow - 1;

    // 5. Total Row
    if (data.propertiesData.length > 0) {
        const totalRowIdx = currentRow;
        worksheet.mergeCells(`A${totalRowIdx}:D${totalRowIdx}`);
        worksheet.getCell(`A${totalRowIdx}`).value = 'CONSOLIDATED TOTALS';
        worksheet.getCell(`A${totalRowIdx}`).font = { name: 'Calibri', size: 10, bold: true };
        worksheet.getCell(`A${totalRowIdx}`).alignment = { horizontal: 'right', vertical: 'middle' };

        worksheet.getCell(`E${totalRowIdx}`).value = { formula: `SUM(E${startDataRow}:E${endDataRow})` };
        worksheet.getCell(`F${totalRowIdx}`).value = { formula: `SUM(F${startDataRow}:F${endDataRow})` };
        worksheet.getCell(`G${totalRowIdx}`).value = { formula: `SUM(G${startDataRow}:G${endDataRow})` };
        worksheet.getCell(`H${totalRowIdx}`).value = { formula: `SUM(H${startDataRow}:H${endDataRow})` };
        worksheet.getCell(`I${totalRowIdx}`).value = { formula: `SUM(I${startDataRow}:I${endDataRow})` };
        worksheet.getCell(`J${totalRowIdx}`).value = { formula: `SUM(J${startDataRow}:J${endDataRow})` };

        worksheet.getCell(`I${totalRowIdx}`).numFmt = '₹#,##0.00';
        worksheet.getCell(`J${totalRowIdx}`).numFmt = '₹#,##0.00';

        ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'M'].forEach(c => {
            const cell = worksheet.getCell(`${c}${totalRowIdx}`);
            cell.font = { name: 'Calibri', size: 10, bold: true };
            cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE2E8F0' } };
            cell.border = {
                top: { style: 'medium', color: { argb: 'FF64748B' } },
                bottom: { style: 'double', color: { argb: 'FF64748B' } },
                left: { style: 'thin', color: { argb: 'FFCBD5E1' } },
                right: { style: 'thin', color: { argb: 'FFCBD5E1' } },
            };
        });
        worksheet.getRow(totalRowIdx).height = 24;
    }
}

/**
 * Generates a multi-sheet Excel workbook containing:
 * 1. "All Sites Summary" sheet (Consolidated overview matrix)
 * 2. One individual worksheet per property/floor requisition
 */
export async function generateAllPropertiesRequisitionExcelWorkbook(data: MultiPropertyExportData): Promise<Buffer> {
    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'Autopilot FMS Procurement System';
    workbook.lastModifiedBy = data.exportedBy || 'Autopilot Procurement';
    workbook.created = new Date();

    // 1. Create Summary Sheet
    const summarySheet = workbook.addWorksheet('All Sites Summary', {
        pageSetup: { paperSize: 9, orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
        views: [{ state: 'frozen', ySplit: 6 }]
    });

    // 2. Pre-calculate unique sheet names for each property
    const usedNames = new Set<string>(['all sites summary']);
    const sheetNameMap = new Map<number, string>();

    data.propertiesData.forEach((prop, idx) => {
        const rawName = prop.floorTag && prop.floorTag !== 'All Floors'
            ? `${prop.propertyName} - ${prop.floorTag}`
            : prop.propertyName;
        const sheetName = sanitizeExcelSheetName(rawName, idx, usedNames);
        sheetNameMap.set(idx, sheetName);
    });

    // 3. Populate each individual Property Worksheet
    data.propertiesData.forEach((prop, idx) => {
        const sheetName = sheetNameMap.get(idx) || `Site ${idx + 1}`;
        const propSheet = workbook.addWorksheet(sheetName, {
            pageSetup: { paperSize: 9, orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 }
        });
        populateRequisitionWorksheet(propSheet, prop);
    });

    // 4. Populate Summary Worksheet
    populateSummaryWorksheet(summarySheet, data, sheetNameMap);

    const buffer = await workbook.xlsx.writeBuffer();
    return Buffer.from(buffer);
}

export interface VendorDispatchSiteItem {
    category: string;
    name: string;
    brand?: string;
    details?: string;
    qty: number;
    uom: string;
}

export interface VendorDispatchSiteGroup {
    site_name: string;
    items: VendorDispatchSiteItem[];
}

/**
 * Generates a vendor-specific Excel workbook with one worksheet per Site,
 * sectioned by Requisition Format (Beverages, Tissues, HK Materials).
 */
export async function generateVendorRequisitionWorkbook(
    vendorName: string,
    sites: VendorDispatchSiteGroup[],
    meta: { monthName: string; year: number }
): Promise<Buffer> {
    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'Autopilot FMS Procurement System';
    workbook.created = new Date();

    const usedNames = new Set<string>();

    for (let sIdx = 0; sIdx < sites.length; sIdx++) {
        const site = sites[sIdx];
        const sheetName = sanitizeExcelSheetName(site.site_name || `Site ${sIdx + 1}`, sIdx, usedNames);
        const ws = workbook.addWorksheet(sheetName, {
            pageSetup: { paperSize: 9, orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 }
        });

        ws.columns = [
            { width: 8 },  // #
            { width: 38 }, // Product Name/Type
            { width: 22 }, // Specific Brand if any
            { width: 16 }, // Color, Size
            { width: 12 }, // Qty
            { width: 14 }, // UOM
        ];

        const titleRow = ws.addRow([`${vendorName} — ${site.site_name} (${meta.monthName} ${meta.year})`]);
        ws.mergeCells(titleRow.number, 1, titleRow.number, 6);
        titleRow.font = { bold: true, size: 12 };
        titleRow.height = 22;

        const buckets: Array<{ label: string; match: (cat: string) => boolean }> = [
            {
                label: 'Requisition Format - (Tea/Coffee) / Beverages',
                match: (c) => /beverage|tea|coffee|ccd/i.test(c),
            },
            {
                label: 'Requisition Format - Tissues',
                match: (c) => /tissue/i.test(c),
            },
            {
                label: 'Requisition Format - HK Materials',
                match: (c) => !/beverage|tea|coffee|ccd|tissue/i.test(c),
            },
        ];

        for (const bucket of buckets) {
            const bucketItems = site.items.filter(i => bucket.match(i.category || 'HK'));
            if (bucketItems.length === 0) continue;

            ws.addRow([]);
            const secRow = ws.addRow([bucket.label]);
            ws.mergeCells(secRow.number, 1, secRow.number, 6);
            secRow.font = { bold: true, size: 11 };
            secRow.eachCell(c => {
                c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE2E8F0' } };
            });

            const hdr = ws.addRow(['#', 'Product Name/Type', 'Specific Brand if any', 'Color, Size', 'Qty', 'UOM']);
            hdr.font = { bold: true, size: 10 };
            hdr.eachCell(c => {
                c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };
                c.border = {
                    top: { style: 'thin', color: { argb: 'FF94A3B8' } },
                    bottom: { style: 'thin', color: { argb: 'FF94A3B8' } },
                    left: { style: 'thin', color: { argb: 'FF94A3B8' } },
                    right: { style: 'thin', color: { argb: 'FF94A3B8' } },
                };
            });

            bucketItems.forEach((item, idx) => {
                const row = ws.addRow([
                    idx + 1,
                    item.name,
                    item.brand || '',
                    item.details || '',
                    item.qty,
                    item.uom || 'pcs',
                ]);
                row.eachCell((c, colNum) => {
                    c.border = {
                        top: { style: 'thin', color: { argb: 'FFCBD5E1' } },
                        bottom: { style: 'thin', color: { argb: 'FFCBD5E1' } },
                        left: { style: 'thin', color: { argb: 'FFCBD5E1' } },
                        right: { style: 'thin', color: { argb: 'FFCBD5E1' } },
                    };
                    if (colNum === 1 || colNum === 5) {
                        c.alignment = { horizontal: 'center' };
                    }
                });
            });
        }
    }

    if (sites.length === 0) {
        workbook.addWorksheet('Empty').addRow(['No items assigned']);
    }

    const buffer = await workbook.xlsx.writeBuffer();
    return Buffer.from(buffer);
}

export interface CumulativeApprovalSheetRow {
    site_name: string;
    beverage_pi: number;
    beverage_variance: number;
    beverage_budget: number;
    beverage_remark: string;
    hk_tissue_pi: number;
    hk_tissue_variance: number;
    hk_tissue_budget: number;
    hk_tissue_remark: string;
}

export interface CumulativeApprovalSheetTotals {
    beverage_pi: number;
    beverage_variance: number;
    beverage_budget: number;
    hk_tissue_pi: number;
    hk_tissue_variance: number;
    hk_tissue_budget: number;
}

/**
 * Generates the cumulative Budget vs PI Approval Summary Excel matching the
 * procurement approval sheet format (yellow header, Overbudget in red).
 */
export async function generateCumulativeApprovalWorkbook(
    rows: CumulativeApprovalSheetRow[],
    totals: CumulativeApprovalSheetTotals,
    meta?: { monthName?: string; year?: number; organizationName?: string }
): Promise<Buffer> {
    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'Autopilot FMS Procurement System';
    workbook.created = new Date();

    const sheetLabel = meta?.monthName && meta?.year
        ? `${meta.monthName} ${meta.year}`.slice(0, 31)
        : 'Approval Summary';
    const ws = workbook.addWorksheet(sheetLabel, {
        pageSetup: { paperSize: 9, orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 }
    });

    ws.columns = [
        { width: 24 }, // A: Site
        { width: 15 }, // B: Beverage (Pi)
        { width: 14 }, // C: Beverage Variance
        { width: 15 }, // D: Beverage Bud
        { width: 14 }, // E: Beverage Remark
        { width: 16 }, // F: Hk+Tissue (PI)
        { width: 14 }, // G: HK Variance
        { width: 18 }, // H: HK & Tissue Budget
        { width: 14 }, // I: HK Remark
    ];

    const headers = [
        'Site',
        'Beverage (Pi)',
        'Variance',
        'Beverage Bud',
        'Remark',
        'Hk+Tissue (PI)',
        'Variance',
        'HK & Tissue Budget',
        'Remark',
    ];

    const headerRow = ws.addRow(headers);
    headerRow.height = 26;
    headerRow.eachCell((cell) => {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFF00' } };
        cell.font = { bold: true, size: 11, color: { argb: 'FF000000' } };
        cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
        cell.border = {
            top: { style: 'thin', color: { argb: 'FF000000' } },
            bottom: { style: 'thin', color: { argb: 'FF000000' } },
            left: { style: 'thin', color: { argb: 'FF000000' } },
            right: { style: 'thin', color: { argb: 'FF000000' } },
        };
    });

    const thinBorder: Partial<ExcelJS.Borders> = {
        top: { style: 'thin', color: { argb: 'FF9CA3AF' } },
        bottom: { style: 'thin', color: { argb: 'FF9CA3AF' } },
        left: { style: 'thin', color: { argb: 'FF9CA3AF' } },
        right: { style: 'thin', color: { argb: 'FF9CA3AF' } },
    };

    for (const r of rows) {
        const row = ws.addRow([
            r.site_name,
            r.beverage_pi || 0,
            r.beverage_variance || 0,
            r.beverage_budget || 0,
            r.beverage_remark || '',
            r.hk_tissue_pi || 0,
            r.hk_tissue_variance || 0,
            r.hk_tissue_budget || 0,
            r.hk_tissue_remark || '',
        ]);
        row.height = 20;
        row.eachCell((cell, colNumber) => {
            cell.border = thinBorder;
            cell.alignment = {
                horizontal: colNumber === 1 ? 'left' : colNumber === 5 || colNumber === 9 ? 'center' : 'right',
                vertical: 'middle',
            };
            if ([2, 3, 4, 6, 7, 8].includes(colNumber)) {
                cell.numFmt = '#,##0';
            }
            if ((colNumber === 5 && r.beverage_remark === 'Overbudget') ||
                (colNumber === 9 && r.hk_tissue_remark === 'Overbudget')) {
                cell.font = { bold: true, color: { argb: 'FFDC2626' } };
            }
        });
    }

    const totalRow = ws.addRow([
        'Total',
        totals.beverage_pi,
        totals.beverage_variance,
        totals.beverage_budget,
        '',
        totals.hk_tissue_pi,
        totals.hk_tissue_variance,
        totals.hk_tissue_budget,
        '',
    ]);
    totalRow.height = 22;
    totalRow.eachCell((cell, colNumber) => {
        cell.font = { bold: true, size: 11 };
        cell.border = {
            top: { style: 'medium', color: { argb: 'FF000000' } },
            bottom: { style: 'medium', color: { argb: 'FF000000' } },
            left: { style: 'thin', color: { argb: 'FF000000' } },
            right: { style: 'thin', color: { argb: 'FF000000' } },
        };
        cell.alignment = { horizontal: colNumber === 1 ? 'left' : 'right', vertical: 'middle' };
        if ([2, 3, 4, 6, 7, 8].includes(colNumber)) {
            cell.numFmt = '#,##0';
        }
    });

    const buffer = await workbook.xlsx.writeBuffer();
    return Buffer.from(buffer);
}

export interface VendorDispatchSiteItem {
    category: string;
    name: string;
    brand?: string;
    details?: string;
    qty: number;
    uom: string;
}

export interface VendorDispatchSiteGroup {
    site_name: string;
    items: VendorDispatchSiteItem[];
}

/**
 * Generates a vendor-specific Excel workbook with one worksheet per Site,
 * sectioned by Requisition Format (Beverages, Tissues, HK Materials).
 */
export async function generateVendorRequisitionWorkbook(
    vendorName: string,
    sites: VendorDispatchSiteGroup[],
    meta: { monthName: string; year: number }
): Promise<Buffer> {
    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'Autopilot FMS Procurement System';
    workbook.created = new Date();

    const usedNames = new Set<string>();

    for (let sIdx = 0; sIdx < sites.length; sIdx++) {
        const site = sites[sIdx];
        const sheetName = sanitizeExcelSheetName(site.site_name || `Site ${sIdx + 1}`, sIdx, usedNames);
        const ws = workbook.addWorksheet(sheetName, {
            pageSetup: { paperSize: 9, orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 }
        });

        ws.columns = [
            { width: 8 },  // #
            { width: 38 }, // Product Name/Type
            { width: 22 }, // Specific Brand if any
            { width: 16 }, // Color, Size
            { width: 12 }, // Qty
            { width: 14 }, // UOM
        ];

        const titleRow = ws.addRow([`${vendorName} — ${site.site_name} (${meta.monthName} ${meta.year})`]);
        ws.mergeCells(titleRow.number, 1, titleRow.number, 6);
        titleRow.font = { bold: true, size: 12 };
        titleRow.height = 22;

        const buckets: Array<{ label: string; match: (cat: string) => boolean }> = [
            {
                label: 'Requisition Format - (Tea/Coffee) / Beverages',
                match: (c) => /beverage|tea|coffee|ccd/i.test(c),
            },
            {
                label: 'Requisition Format - Tissues',
                match: (c) => /tissue/i.test(c),
            },
            {
                label: 'Requisition Format - HK Materials',
                match: (c) => !/beverage|tea|coffee|ccd|tissue/i.test(c),
            },
        ];

        for (const bucket of buckets) {
            const bucketItems = site.items.filter(i => bucket.match(i.category || 'HK'));
            if (bucketItems.length === 0) continue;

            ws.addRow([]);
            const secRow = ws.addRow([bucket.label]);
            ws.mergeCells(secRow.number, 1, secRow.number, 6);
            secRow.font = { bold: true, size: 11 };
            secRow.eachCell(c => {
                c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE2E8F0' } };
            });

            const hdr = ws.addRow(['#', 'Product Name/Type', 'Specific Brand if any', 'Color, Size', 'Qty', 'UOM']);
            hdr.font = { bold: true, size: 10 };
            hdr.eachCell(c => {
                c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };
                c.border = {
                    top: { style: 'thin', color: { argb: 'FF94A3B8' } },
                    bottom: { style: 'thin', color: { argb: 'FF94A3B8' } },
                    left: { style: 'thin', color: { argb: 'FF94A3B8' } },
                    right: { style: 'thin', color: { argb: 'FF94A3B8' } },
                };
            });

            bucketItems.forEach((item, idx) => {
                const row = ws.addRow([
                    idx + 1,
                    item.name,
                    item.brand || '',
                    item.details || '',
                    item.qty,
                    item.uom || 'pcs',
                ]);
                row.eachCell((c, colNum) => {
                    c.border = {
                        top: { style: 'thin', color: { argb: 'FFCBD5E1' } },
                        bottom: { style: 'thin', color: { argb: 'FFCBD5E1' } },
                        left: { style: 'thin', color: { argb: 'FFCBD5E1' } },
                        right: { style: 'thin', color: { argb: 'FFCBD5E1' } },
                    };
                    if (colNum === 1 || colNum === 5) {
                        c.alignment = { horizontal: 'center' };
                    }
                });
            });
        }
    }

    if (sites.length === 0) {
        workbook.addWorksheet('Empty').addRow(['No items assigned']);
    }

    const buffer = await workbook.xlsx.writeBuffer();
    return Buffer.from(buffer);
}

/**
 * Generates a single-property Excel workbook (backward-compatible).
 */
export async function generateRequisitionExcelWorkbook(data: RequisitionExportData): Promise<Buffer> {
    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'Autopilot FMS Procurement System';
    workbook.lastModifiedBy = data.requesterName || 'Autopilot';
    workbook.created = new Date();

    const usedNames = new Set<string>();
    const sheetName = sanitizeExcelSheetName(data.propertyName || 'Requisition', 0, usedNames);
    const worksheet = workbook.addWorksheet(sheetName, {
        pageSetup: { paperSize: 9, orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 }
    });

    populateRequisitionWorksheet(worksheet, data);

    const buffer = await workbook.xlsx.writeBuffer();
    return Buffer.from(buffer);
}

export interface VendorDispatchSiteItem {
    category: string;
    name: string;
    brand?: string;
    details?: string;
    qty: number;
    uom: string;
}

export interface VendorDispatchSiteGroup {
    site_name: string;
    items: VendorDispatchSiteItem[];
}

/**
 * Generates a vendor-specific Excel workbook with one worksheet per Site,
 * sectioned by Requisition Format (Beverages, Tissues, HK Materials).
 */
export async function generateVendorRequisitionWorkbook(
    vendorName: string,
    sites: VendorDispatchSiteGroup[],
    meta: { monthName: string; year: number }
): Promise<Buffer> {
    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'Autopilot FMS Procurement System';
    workbook.created = new Date();

    const usedNames = new Set<string>();

    for (let sIdx = 0; sIdx < sites.length; sIdx++) {
        const site = sites[sIdx];
        const sheetName = sanitizeExcelSheetName(site.site_name || `Site ${sIdx + 1}`, sIdx, usedNames);
        const ws = workbook.addWorksheet(sheetName, {
            pageSetup: { paperSize: 9, orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 }
        });

        ws.columns = [
            { width: 8 },  // #
            { width: 38 }, // Product Name/Type
            { width: 22 }, // Specific Brand if any
            { width: 16 }, // Color, Size
            { width: 12 }, // Qty
            { width: 14 }, // UOM
        ];

        const titleRow = ws.addRow([`${vendorName} — ${site.site_name} (${meta.monthName} ${meta.year})`]);
        ws.mergeCells(titleRow.number, 1, titleRow.number, 6);
        titleRow.font = { bold: true, size: 12 };
        titleRow.height = 22;

        const buckets: Array<{ label: string; match: (cat: string) => boolean }> = [
            {
                label: 'Requisition Format - (Tea/Coffee) / Beverages',
                match: (c) => /beverage|tea|coffee|ccd/i.test(c),
            },
            {
                label: 'Requisition Format - Tissues',
                match: (c) => /tissue/i.test(c),
            },
            {
                label: 'Requisition Format - HK Materials',
                match: (c) => !/beverage|tea|coffee|ccd|tissue/i.test(c),
            },
        ];

        for (const bucket of buckets) {
            const bucketItems = site.items.filter(i => bucket.match(i.category || 'HK'));
            if (bucketItems.length === 0) continue;

            ws.addRow([]);
            const secRow = ws.addRow([bucket.label]);
            ws.mergeCells(secRow.number, 1, secRow.number, 6);
            secRow.font = { bold: true, size: 11 };
            secRow.eachCell(c => {
                c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE2E8F0' } };
            });

            const hdr = ws.addRow(['#', 'Product Name/Type', 'Specific Brand if any', 'Color, Size', 'Qty', 'UOM']);
            hdr.font = { bold: true, size: 10 };
            hdr.eachCell(c => {
                c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };
                c.border = {
                    top: { style: 'thin', color: { argb: 'FF94A3B8' } },
                    bottom: { style: 'thin', color: { argb: 'FF94A3B8' } },
                    left: { style: 'thin', color: { argb: 'FF94A3B8' } },
                    right: { style: 'thin', color: { argb: 'FF94A3B8' } },
                };
            });

            bucketItems.forEach((item, idx) => {
                const row = ws.addRow([
                    idx + 1,
                    item.name,
                    item.brand || '',
                    item.details || '',
                    item.qty,
                    item.uom || 'pcs',
                ]);
                row.eachCell((c, colNum) => {
                    c.border = {
                        top: { style: 'thin', color: { argb: 'FFCBD5E1' } },
                        bottom: { style: 'thin', color: { argb: 'FFCBD5E1' } },
                        left: { style: 'thin', color: { argb: 'FFCBD5E1' } },
                        right: { style: 'thin', color: { argb: 'FFCBD5E1' } },
                    };
                    if (colNum === 1 || colNum === 5) {
                        c.alignment = { horizontal: 'center' };
                    }
                });
            });
        }
    }

    if (sites.length === 0) {
        workbook.addWorksheet('Empty').addRow(['No items assigned']);
    }

    const buffer = await workbook.xlsx.writeBuffer();
    return Buffer.from(buffer);
}

export interface CumulativeApprovalSheetRow {
    site_name: string;
    beverage_pi: number;
    beverage_variance: number;
    beverage_budget: number;
    beverage_remark: string;
    hk_tissue_pi: number;
    hk_tissue_variance: number;
    hk_tissue_budget: number;
    hk_tissue_remark: string;
}

export interface CumulativeApprovalSheetTotals {
    beverage_pi: number;
    beverage_variance: number;
    beverage_budget: number;
    hk_tissue_pi: number;
    hk_tissue_variance: number;
    hk_tissue_budget: number;
}

/**
 * Generates the cumulative Budget vs PI Approval Summary Excel matching the
 * procurement approval sheet format (yellow header, Overbudget in red).
 */
export async function generateCumulativeApprovalWorkbook(
    rows: CumulativeApprovalSheetRow[],
    totals: CumulativeApprovalSheetTotals,
    meta?: { monthName?: string; year?: number; organizationName?: string }
): Promise<Buffer> {
    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'Autopilot FMS Procurement System';
    workbook.created = new Date();

    const sheetLabel = meta?.monthName && meta?.year
        ? `${meta.monthName} ${meta.year}`.slice(0, 31)
        : 'Approval Summary';
    const ws = workbook.addWorksheet(sheetLabel, {
        pageSetup: { paperSize: 9, orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 }
    });

    ws.columns = [
        { width: 24 }, // A: Site
        { width: 15 }, // B: Beverage (Pi)
        { width: 14 }, // C: Beverage Variance
        { width: 15 }, // D: Beverage Bud
        { width: 14 }, // E: Beverage Remark
        { width: 16 }, // F: Hk+Tissue (PI)
        { width: 14 }, // G: HK Variance
        { width: 18 }, // H: HK & Tissue Budget
        { width: 14 }, // I: HK Remark
    ];

    const headers = [
        'Site',
        'Beverage (Pi)',
        'Variance',
        'Beverage Bud',
        'Remark',
        'Hk+Tissue (PI)',
        'Variance',
        'HK & Tissue Budget',
        'Remark',
    ];

    const headerRow = ws.addRow(headers);
    headerRow.height = 26;
    headerRow.eachCell((cell) => {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFF00' } };
        cell.font = { bold: true, size: 11, color: { argb: 'FF000000' } };
        cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
        cell.border = {
            top: { style: 'thin', color: { argb: 'FF000000' } },
            bottom: { style: 'thin', color: { argb: 'FF000000' } },
            left: { style: 'thin', color: { argb: 'FF000000' } },
            right: { style: 'thin', color: { argb: 'FF000000' } },
        };
    });

    const thinBorder: Partial<ExcelJS.Borders> = {
        top: { style: 'thin', color: { argb: 'FF9CA3AF' } },
        bottom: { style: 'thin', color: { argb: 'FF9CA3AF' } },
        left: { style: 'thin', color: { argb: 'FF9CA3AF' } },
        right: { style: 'thin', color: { argb: 'FF9CA3AF' } },
    };

    for (const r of rows) {
        const row = ws.addRow([
            r.site_name,
            r.beverage_pi || 0,
            r.beverage_variance || 0,
            r.beverage_budget || 0,
            r.beverage_remark || '',
            r.hk_tissue_pi || 0,
            r.hk_tissue_variance || 0,
            r.hk_tissue_budget || 0,
            r.hk_tissue_remark || '',
        ]);
        row.height = 20;
        row.eachCell((cell, colNumber) => {
            cell.border = thinBorder;
            cell.alignment = {
                horizontal: colNumber === 1 ? 'left' : colNumber === 5 || colNumber === 9 ? 'center' : 'right',
                vertical: 'middle',
            };
            if ([2, 3, 4, 6, 7, 8].includes(colNumber)) {
                cell.numFmt = '#,##0';
            }
            if ((colNumber === 5 && r.beverage_remark === 'Overbudget') ||
                (colNumber === 9 && r.hk_tissue_remark === 'Overbudget')) {
                cell.font = { bold: true, color: { argb: 'FFDC2626' } };
            }
        });
    }

    const totalRow = ws.addRow([
        'Total',
        totals.beverage_pi,
        totals.beverage_variance,
        totals.beverage_budget,
        '',
        totals.hk_tissue_pi,
        totals.hk_tissue_variance,
        totals.hk_tissue_budget,
        '',
    ]);
    totalRow.height = 22;
    totalRow.eachCell((cell, colNumber) => {
        cell.font = { bold: true, size: 11 };
        cell.border = {
            top: { style: 'medium', color: { argb: 'FF000000' } },
            bottom: { style: 'medium', color: { argb: 'FF000000' } },
            left: { style: 'thin', color: { argb: 'FF000000' } },
            right: { style: 'thin', color: { argb: 'FF000000' } },
        };
        cell.alignment = { horizontal: colNumber === 1 ? 'left' : 'right', vertical: 'middle' };
        if ([2, 3, 4, 6, 7, 8].includes(colNumber)) {
            cell.numFmt = '#,##0';
        }
    });

    const buffer = await workbook.xlsx.writeBuffer();
    return Buffer.from(buffer);
}

export interface VendorDispatchSiteItem {
    category: string;
    name: string;
    brand?: string;
    details?: string;
    qty: number;
    uom: string;
}

export interface VendorDispatchSiteGroup {
    site_name: string;
    items: VendorDispatchSiteItem[];
}

/**
 * Generates a vendor-specific Excel workbook with one worksheet per Site,
 * sectioned by Requisition Format (Beverages, Tissues, HK Materials).
 */
export async function generateVendorRequisitionWorkbook(
    vendorName: string,
    sites: VendorDispatchSiteGroup[],
    meta: { monthName: string; year: number }
): Promise<Buffer> {
    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'Autopilot FMS Procurement System';
    workbook.created = new Date();

    const usedNames = new Set<string>();

    for (let sIdx = 0; sIdx < sites.length; sIdx++) {
        const site = sites[sIdx];
        const sheetName = sanitizeExcelSheetName(site.site_name || `Site ${sIdx + 1}`, sIdx, usedNames);
        const ws = workbook.addWorksheet(sheetName, {
            pageSetup: { paperSize: 9, orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 }
        });

        ws.columns = [
            { width: 8 },  // #
            { width: 38 }, // Product Name/Type
            { width: 22 }, // Specific Brand if any
            { width: 16 }, // Color, Size
            { width: 12 }, // Qty
            { width: 14 }, // UOM
        ];

        const titleRow = ws.addRow([`${vendorName} — ${site.site_name} (${meta.monthName} ${meta.year})`]);
        ws.mergeCells(titleRow.number, 1, titleRow.number, 6);
        titleRow.font = { bold: true, size: 12 };
        titleRow.height = 22;

        const buckets: Array<{ label: string; match: (cat: string) => boolean }> = [
            {
                label: 'Requisition Format - (Tea/Coffee) / Beverages',
                match: (c) => /beverage|tea|coffee|ccd/i.test(c),
            },
            {
                label: 'Requisition Format - Tissues',
                match: (c) => /tissue/i.test(c),
            },
            {
                label: 'Requisition Format - HK Materials',
                match: (c) => !/beverage|tea|coffee|ccd|tissue/i.test(c),
            },
        ];

        for (const bucket of buckets) {
            const bucketItems = site.items.filter(i => bucket.match(i.category || 'HK'));
            if (bucketItems.length === 0) continue;

            ws.addRow([]);
            const secRow = ws.addRow([bucket.label]);
            ws.mergeCells(secRow.number, 1, secRow.number, 6);
            secRow.font = { bold: true, size: 11 };
            secRow.eachCell(c => {
                c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE2E8F0' } };
            });

            const hdr = ws.addRow(['#', 'Product Name/Type', 'Specific Brand if any', 'Color, Size', 'Qty', 'UOM']);
            hdr.font = { bold: true, size: 10 };
            hdr.eachCell(c => {
                c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };
                c.border = {
                    top: { style: 'thin', color: { argb: 'FF94A3B8' } },
                    bottom: { style: 'thin', color: { argb: 'FF94A3B8' } },
                    left: { style: 'thin', color: { argb: 'FF94A3B8' } },
                    right: { style: 'thin', color: { argb: 'FF94A3B8' } },
                };
            });

            bucketItems.forEach((item, idx) => {
                const row = ws.addRow([
                    idx + 1,
                    item.name,
                    item.brand || '',
                    item.details || '',
                    item.qty,
                    item.uom || 'pcs',
                ]);
                row.eachCell((c, colNum) => {
                    c.border = {
                        top: { style: 'thin', color: { argb: 'FFCBD5E1' } },
                        bottom: { style: 'thin', color: { argb: 'FFCBD5E1' } },
                        left: { style: 'thin', color: { argb: 'FFCBD5E1' } },
                        right: { style: 'thin', color: { argb: 'FFCBD5E1' } },
                    };
                    if (colNum === 1 || colNum === 5) {
                        c.alignment = { horizontal: 'center' };
                    }
                });
            });
        }
    }

    if (sites.length === 0) {
        workbook.addWorksheet('Empty').addRow(['No items assigned']);
    }

    const buffer = await workbook.xlsx.writeBuffer();
    return Buffer.from(buffer);
}
