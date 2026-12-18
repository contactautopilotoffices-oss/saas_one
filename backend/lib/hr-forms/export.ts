import ExcelJS from 'exceljs';
import type { SupabaseClient } from '@supabase/supabase-js';
import { EMAIL_KEY, followUpKey, hasFollowUp, scoreOf, settingsOf, type FormResponse, type ManagedForm, type Question } from './schema';

export const MAX_EXPORT_ROWS = 20000;

export async function allResponses(db: SupabaseClient, form: ManagedForm): Promise<FormResponse[]> {
  const rows: FormResponse[] = [];
  for (let start = 0; start < Math.min(form.response_count, MAX_EXPORT_ROWS); start += 1000) {
    const page = await db.from('hr_form_responses').select('number,submitted_at,questions,answers').eq('form_id', form.id)
      .lte('number', form.response_count).order('number').range(start, start + 999);
    if (page.error) throw page.error;
    rows.push(...(page.data as FormResponse[]));
    if (page.data.length < 1000) break;
  }
  return rows;
}

// Spreadsheet apps run cells that start with these as formulas; answers are text, never formulas.
const cell = (value: unknown) => {
  const text = Array.isArray(value) ? value.join(', ') : typeof value === 'string' ? value : '';
  return /^[=+\-@\t\r]/.test(text) ? "'" + text : text;
};

export async function responsesWorkbook(form: ManagedForm, responses: FormResponse[]): Promise<Buffer> {
  const settings = settingsOf(form);
  // Current questions first, then any question that was removed after people answered it.
  const questions: Question[] = [...form.questions];
  for (const r of responses) for (const q of r.questions) if (!questions.some(x => x.id === q.id)) questions.push(q);
  const askedFollowUp = (q: Question) => hasFollowUp(q) || responses.some(r => typeof r.answers[followUpKey(q.id)] === 'string');
  const askedEmail = settings.collectEmail === 'input' || responses.some(r => typeof r.answers[EMAIL_KEY] === 'string');
  const graded = settings.quiz || responses.some(r => scoreOf(r.questions, r.answers));

  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet('Responses', { views: [{ state: 'frozen', ySplit: 1 }] });
  const headers = ['Response', 'Submitted at', ...(askedEmail ? ['Email'] : []), ...(graded ? ['Score', 'Out of'] : [])];
  for (const q of questions) {
    headers.push(q.label);
    if (askedFollowUp(q)) headers.push(q.label + ' (follow-up: ' + (q.followUpPrompt || 'note') + ')');
  }
  sheet.addRow(headers.map(cell));
  sheet.getRow(1).font = { bold: true };
  for (const r of responses) {
    const score = graded ? scoreOf(r.questions, r.answers) : null;
    const row: (string | number | Date)[] = [r.number, new Date(r.submitted_at), ...(askedEmail ? [cell(r.answers[EMAIL_KEY])] : []),
      ...(graded ? [score?.score ?? '', score?.total ?? ''] : [])];
    for (const q of questions) {
      row.push(cell(r.answers[q.id]));
      if (askedFollowUp(q)) row.push(cell(r.answers[followUpKey(q.id)]));
    }
    sheet.addRow(row);
  }
  sheet.getColumn(2).numFmt = 'yyyy-mm-dd hh:mm';
  sheet.columns.forEach((column, i) => { column.width = i < 2 ? 18 : Math.min(48, Math.max(14, String(headers[i] ?? '').length + 2)); });
  return Buffer.from(await book.xlsx.writeBuffer());
}

export const exportName = (title: string) => (title.replace(/[^\w\s-]/g, '').trim().slice(0, 80) || 'Form') + ' responses';

// Upload the workbook to the connected Google account as a new Google Sheet and return its link.
export async function uploadToSheets(headers: Record<string, string>, name: string, workbook: Buffer, send: typeof fetch = fetch): Promise<string> {
  const boundary = 'hrform' + crypto.randomUUID().replaceAll('-', '');
  const metadata = JSON.stringify({ name, mimeType: 'application/vnd.google-apps.spreadsheet' });
  const body = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n--${boundary}\r\nContent-Type: application/vnd.openxmlformats-officedocument.spreadsheetml.sheet\r\n\r\n`),
    workbook, Buffer.from(`\r\n--${boundary}--`),
  ]);
  const response = await send('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,webViewLink', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(45000),
    headers: { ...headers, 'Content-Type': `multipart/related; boundary=${boundary}` }, body,
  });
  const result = await response.json().catch(() => null) as { id?: string; webViewLink?: string } | null;
  if (!response.ok || !result?.id) throw Error('Google Sheets did not accept the file. Reconnect Google Sheets and try again.');
  return result.webViewLink ?? `https://docs.google.com/spreadsheets/d/${encodeURIComponent(result.id)}/edit`;
}
