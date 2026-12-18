import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { SupabaseClient } from '@supabase/supabase-js';
import { renderPdf } from '../reports/taskManagerUsage/renderPdf';
import { CandidateActionError } from './records';
import { documentSchema, letterFields, letterTemplate, type LetterDocument } from './final-offer-document';

const escape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const rich = (s: string) => escape(s).replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/\n/g, '<br>');
const img = (src: string, style: string) => src ? `<img alt="" src="${src}" style="${style}">` : '';
export async function readFinalTemplate(db: SupabaseClient, orgId: string): Promise<LetterDocument> {
    const { data, error } = await db.from('recruitment_final_letter_templates').select('document').eq('organization_id', orgId).maybeSingle();
    if (error) throw error;
    if (data) return documentSchema.parse(data.document);
    const asset = async (name: string) => 'data:image/png;base64,' + (await readFile(path.join(process.cwd(), 'backend/lib/candidates/offer-art', name + '.png'))).toString('base64');
    const [logo, pin, skyline] = await Promise.all(['logo','pin','skyline'].map(asset));
    const sign = orgId === process.env.NEXT_PUBLIC_AUTOPILOT_ORG_ID && process.env.OFFER_LETTER_SIGNATURE_PNG;
    return { ...letterTemplate, logo, pin, skyline, signature: sign ? 'data:image/png;base64,' + sign : '' };
}

export async function printFinalLetter(input: LetterDocument) {
    const d = documentSchema.parse(input);
    if (Object.keys(letterFields).some(k => /\{\{[^}]+\}\}/.test(d[k as keyof LetterDocument])))
        throw new CandidateActionError(400, 'Fill the remaining {{blanks}} before generating the PDF.');
    const rows = d.table.trim().split('\n').map(line => line.split('|').map(cell => cell.trim()));
    if (!d.body.trim() || rows.some(row => row.length !== 3)) throw new CandidateActionError(400, 'Enter the letter text and three cells per salary row, separated by |.');
    const header = `<div style="width:100%;transform:translateY(-15pt);padding:0 12pt;display:flex;align-items:flex-start;justify-content:space-between;font:11.6pt/1.22 Arial;color:#101d23">${img(d.logo,'width:120pt;height:38pt;object-fit:contain;margin-top:13pt')}
      <div style="display:flex;width:275pt;align-items:center">${img(d.pin,'width:45pt;height:82pt;object-fit:contain')}<div style="white-space:pre-wrap;overflow-wrap:anywhere;margin-left:5pt;transform:translateY(8pt)">${escape(d.address)}</div></div></div>`;
    const footer = `<div style="width:100%;transform:translateY(7pt);margin-bottom:-10px">${img(d.skyline,'width:100%;height:88pt;display:block')}</div>`;
    const signatures = (annexure: boolean) => `<div class="sign"><div><b>${rich(d.companySign)}</b><p>${img(d.signature,'width:88pt;height:38pt;object-fit:contain')}</p>${annexure ? '' : '<b>'+rich(d.designation)+'</b>'}</div><div><b>${rich(d.accepted)}</b><p>${rich(d.signLine)}</p>${rich(d.employeeLine)}${annexure ? '' : '<p>'+rich(d.dateLine)+'</p>'}</div></div>`;
    const html = `<!doctype html><meta charset="utf-8"><style>
    @page{size:A4;margin:93pt 32pt 72pt 28pt}*{box-sizing:border-box}body{font:10.25pt/1.16 "Times New Roman",serif;color:#111;margin:0;overflow-wrap:anywhere}
    .date,h1,.body,.body+.sign{margin-right:18pt}.body p:nth-child(6){margin-top:25pt}h1,h2{text-align:center;font-size:10.8pt;margin:8pt 0 17pt}h1{margin-right:18pt;text-decoration:underline}.date{text-align:right;font-weight:bold}.body p{margin:0 0 13pt;text-align:justify}
    .sign{display:flex;justify-content:space-between;gap:12pt;margin:23pt 0 0;text-align:center;break-inside:avoid}.sign>div{width:42%}.sign p{margin:17pt 0 12pt}
    .annex,.last{break-before:page}.annex h2{margin:21pt 0 34pt}table{border-collapse:collapse;width:calc(100% - 21pt);margin-left:21pt;font-size:10pt;table-layout:fixed}
    th,td{border:.75pt solid #111;padding:5.8pt 1pt;text-align:center}tr{break-inside:avoid}td:first-child{text-align:left;font-weight:bold}
    .body+.sign img{transform:translateX(-14pt)}.sign>div:nth-child(2) p:first-of-type{margin-top:36pt}.note{font-weight:bold;margin:20pt 0 0}.annex .sign{margin-top:10pt}.annex .sign>div:nth-child(2) p:first-of-type{margin-top:25pt}.last .sign{margin:0}</style>
    <div class="date">${rich(d.date)}</div><h1>${rich(d.title)}</h1><div class="body">${d.body.split(/\n\s*\n/).map(p=>'<p>'+rich(p)+'</p>').join('')}</div>${signatures(false)}
    <section class="annex"><h2>${rich(d.annexure)}</h2><table><thead><tr>${rows[0].map(c=>'<th>'+rich(c)+'</th>').join('')}</tr></thead><tbody>${rows.slice(1).map(r=>'<tr>'+r.map(c=>'<td>'+rich(c)+'</td>').join('')+'</tr>' ).join('')}</tbody></table><p class="note">${rich(d.note)}</p>${signatures(true)}</section>
    <div class="last"><div class="sign"><div><b>${rich(d.designation)}</b></div><div>${rich(d.dateLine)}</div></div></div>`;
    return renderPdf(html, '', { headerTemplate: header, footerTemplate: footer });
}
