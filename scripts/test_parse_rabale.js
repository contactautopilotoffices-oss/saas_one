const XLSX = require('xlsx');

const file = 'C:/Users/harsh/.gemini/antigravity/brain/ab33d947-613c-4eb3-a949-a78f55aef4d1/.user_uploaded/media_1794997119050_380e93e5.xlsx';
const wb = XLSX.readFile(file, { cellDates: false, raw: true });

function parseDate(val) {
  if (!val) return null;
  if (typeof val === 'number') {
    const d = XLSX.SSF.parse_date_code(val);
    if (d && d.y > 1900) {
      return `${d.y}-${String(d.m).padStart(2, '0')}-${String(d.d).padStart(2, '0')}`;
    }
    return null;
  }
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (trimmed.toLowerCase() === 'planned date' || trimmed.toLowerCase() === 'done date') return null;
    if (trimmed === '22/1 2026') return '2026-01-22';
    if (trimmed === '22/3/20265') return '2026-03-22';

    const parts = trimmed.split(/[-/.]/);
    if (parts.length === 3) {
      const [a, b, c] = parts;
      if (c.length === 4) return `${c}-${b.padStart(2, '0')}-${a.padStart(2, '0')}`;
      if (a.length === 4) return `${a}-${b.padStart(2, '0')}-${c.padStart(2, '0')}`;
    }
  }
  return null;
}

const sheets = [
  { name: '7th Floor', targetLocation: '7th Floor' },
  { name: '2nd floor', targetLocation: '2nd Floor' }
];

const allRecords = [];

for (const s of sheets) {
  const ws = wb.Sheets[s.name];
  const rows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: null });

  let currentSystem = '';

  for (let r = 4; r < rows.length; r++) {
    const row = rows[r];
    if (!row) continue;

    // Skip section header row
    if (row[0] === 'Inhouse PPM' || row[1] === 'Inhouse PPM' || row[2] === 'Inhouse PPM') {
      currentSystem = '';
      continue;
    }

    if (row[1] != null && String(row[1]).trim()) {
      currentSystem = String(row[1]).trim();
    }

    const siNo = row[0] != null ? String(row[0]).trim() : null;
    const detailName = row[2] != null ? String(row[2]).trim() : null;
    const scopeOfWork = row[3] != null ? String(row[3]).trim() : null;
    const frequency = row[4] != null ? String(row[4]).trim() : 'Quarterly';
    const vendorName = row[5] != null ? String(row[5]).trim() : null;
    const maker = row[8] != null ? String(row[8]).trim() : null;
    const checker = row[9] != null ? String(row[9]).trim() : null;

    if (!currentSystem && !detailName) continue;

    // 12 month triplets from col 10 to 45
    for (let c = 10; c < 46; c += 3) {
      const rawPlanned = row[c];
      if (!rawPlanned) continue;

      const plannedDate = parseDate(rawPlanned);
      if (!plannedDate) continue;

      const rawDone = row[c + 1];
      const doneDate = rawDone ? parseDate(rawDone) : null;
      const remark = row[c + 2] ? String(row[c + 2]).trim() : null;

      let status = 'pending';
      const remLower = (remark || '').toLowerCase();
      if (doneDate || remLower.includes('done') || remLower.includes('completed')) {
        status = 'done';
      } else if (remLower.includes('postponed')) {
        status = 'postponed';
      } else if (remLower.includes('miss')) {
        status = 'skipped';
      }

      allRecords.push({
        location: s.targetLocation,
        si_no: siNo,
        system_name: currentSystem || detailName,
        detail_name: detailName,
        scope_of_work: scopeOfWork,
        frequency,
        vendor_name: vendorName,
        maker,
        checker,
        planned_date: plannedDate,
        done_date: doneDate,
        remark: remark || (status === 'done' ? 'Completed' : null),
        status,
      });
    }
  }
}

console.log('Total records parsed:', allRecords.length);
const byLoc = {};
const byStatus = {};
for (const r of allRecords) {
  byLoc[r.location] = (byLoc[r.location] || 0) + 1;
  byStatus[r.status] = (byStatus[r.status] || 0) + 1;
}
console.log('By location:', byLoc);
console.log('By status:', byStatus);
console.log('Sample record 0:', allRecords[0]);
console.log('Sample record 50:', allRecords[50]);
console.log('Sample record 200:', allRecords[200]);

