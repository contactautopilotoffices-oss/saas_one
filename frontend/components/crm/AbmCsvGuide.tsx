'use client';

import React from 'react';
import { Download, FileSpreadsheet, CheckCircle2, XCircle } from 'lucide-react';
import {
    CSV_COLUMNS,
    CSV_FIELD_GUIDE,
    csvTemplate,
    MAX_CSV_ROWS,
} from '@/frontend/lib/crm/abmOutreach';

/**
 * How to format a lead CSV, and what happens to it afterwards.
 *
 * Everything here is rendered from CSV_COLUMNS and CSV_FIELD_GUIDE, the same
 * constants the parser and the API validator read, so the instructions cannot
 * drift away from the rules actually enforced.
 */

const NEED_STYLES: Record<string, string> = {
    required: 'bg-rose-100 text-rose-700 dark:bg-rose-900/40 dark:text-rose-300',
    'one-of': 'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300',
    optional: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300',
};

const NEED_LABELS: Record<string, string> = {
    required: 'required',
    'one-of': 'need one',
    optional: 'optional',
};

function downloadTemplate() {
    const blob = new Blob([csvTemplate()], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'abm-leads-template.csv';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
}

export default function AbmCsvGuide() {
    return (
        <div className="rounded-xl border border-emerald-300/60 dark:border-emerald-800/60 bg-emerald-50/60 dark:bg-emerald-950/20 overflow-hidden">
            <div className="px-4 py-3 border-b border-emerald-200/60 dark:border-emerald-800/40 flex items-center gap-2.5">
                <FileSpreadsheet className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                <h3 className="text-xs font-black text-text-primary mr-auto">How to format your CSV</h3>
                <button
                    type="button"
                    onClick={downloadTemplate}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-bold rounded-lg bg-emerald-600 text-white hover:bg-emerald-700 transition-colors"
                >
                    <Download className="w-3 h-3" />
                    Template
                </button>
            </div>

            <div className="p-4 space-y-4 text-xs text-text-secondary">
                <div>
                    <p className="font-bold text-text-primary mb-1">The rule, in one line</p>
                    <p>
                        Every row needs a <strong>name</strong>, a <strong>company</strong>, and at least{' '}
                        <strong>one way to reach the person</strong> (phone, email or LinkedIn URL). Rows missing any of
                        those are skipped and listed back to you with their line number, so nothing disappears quietly.
                    </p>
                </div>

                <div>
                    <p className="font-bold text-text-primary mb-1.5">Columns</p>
                    <div className="overflow-x-auto rounded-lg border border-emerald-200/60 dark:border-emerald-800/40 bg-surface">
                        <table className="w-full">
                            <thead>
                                <tr className="text-[10px] text-text-tertiary uppercase tracking-wider bg-surface-elevated/60">
                                    <th className="text-left font-bold py-2 px-3">Column</th>
                                    <th className="text-left font-bold py-2 px-3">Need</th>
                                    <th className="text-left font-bold py-2 px-3">Headings accepted</th>
                                    <th className="text-left font-bold py-2 px-3">Notes</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-border">
                                {CSV_FIELD_GUIDE.map((f) => (
                                    <tr key={f.field}>
                                        <td className="py-2 px-3 font-mono text-[11px] font-bold text-text-primary whitespace-nowrap">
                                            {f.field}
                                        </td>
                                        <td className="py-2 px-3">
                                            <span className={`text-[9px] font-black px-1.5 py-0.5 rounded whitespace-nowrap ${NEED_STYLES[f.need]}`}>
                                                {NEED_LABELS[f.need]}
                                            </span>
                                        </td>
                                        <td className="py-2 px-3 font-mono text-[10px] text-text-tertiary">
                                            {(CSV_COLUMNS[f.field] || []).join(', ')}
                                        </td>
                                        <td className="py-2 px-3 text-[11px]">{f.note}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                    <p className="text-[11px] text-text-tertiary mt-1.5">
                        Headings are matched case-insensitively and spaces are fine, so <span className="font-mono">First Name</span>,{' '}
                        <span className="font-mono">first_name</span> and <span className="font-mono">FIRSTNAME</span> all work.
                        Columns not on this list are ignored, and the upload tells you which ones it ignored so a
                        misspelled heading is obvious.
                    </p>
                </div>

                <div>
                    <p className="font-bold text-text-primary mb-1.5">Example</p>
                    <pre className="bg-surface rounded-lg border border-emerald-200/60 dark:border-emerald-800/40 p-3 overflow-x-auto text-[10px] font-mono leading-relaxed text-text-secondary">
{`first_name,last_name,company,designation,phone,email,linkedin_url
Asha,Mehta,Orgful Technologies,Founder,9812345670,asha@orgful.com,https://linkedin.com/in/ashamehta
Bim,Rao,NoOrg Labs,Head of Admin,,bim@noorg.in,
Cy,,Solo Ventures,,09812345671,,`}
                    </pre>
                    <ul className="mt-2 space-y-1">
                        <li className="flex items-start gap-1.5">
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500 shrink-0 mt-0.5" />
                            <span>Row 2 has everything. Row 3 has no phone but an email, so it is kept. Row 4 has no last name and no email, but a phone, so it is kept.</span>
                        </li>
                        <li className="flex items-start gap-1.5">
                            <XCircle className="w-3.5 h-3.5 text-rose-500 shrink-0 mt-0.5" />
                            <span>A row with a name and company but no phone, email or LinkedIn is skipped: there would be no way to contact them.</span>
                        </li>
                    </ul>
                </div>

                <div>
                    <p className="font-bold text-text-primary mb-1">Phone numbers</p>
                    <p>
                        WhatsApp only reaches Indian mobiles. <span className="font-mono">9812345670</span>,{' '}
                        <span className="font-mono">919812345670</span> and <span className="font-mono">09812345670</span> are
                        all normalised to the same number. Landlines and foreign numbers are stored but dropped from every
                        WhatsApp queue, so those leads are reached on LinkedIn or not at all.
                    </p>
                </div>

                <div>
                    <p className="font-bold text-text-primary mb-1">Limits</p>
                    <p>
                        Up to <strong>{MAX_CSV_ROWS} rows</strong> per upload, saved as UTF-8 CSV. Export from Excel or
                        Sheets with &quot;CSV&quot;, not &quot;CSV UTF-8 with BOM&quot; if you get the choice. The file is
                        read in your browser, and only the rows that pass validation are sent.
                    </p>
                </div>

                <div className="pt-3 border-t border-emerald-200/60 dark:border-emerald-800/40">
                    <p className="font-bold text-text-primary mb-1.5">What happens after you upload</p>
                    <ol className="space-y-1.5 list-decimal list-inside">
                        <li>
                            <strong>You pick the file.</strong> It is parsed in your browser and you see the usable count,
                            which columns were read, which were ignored and which rows were skipped. Nothing has been sent yet.
                        </li>
                        <li>
                            <strong>You press Queue, then Confirm.</strong> One request row is written with your leads attached.
                            No credits are spent, because nothing is scraped, and nobody is messaged yet.
                        </li>
                        <li>
                            <strong>Import.</strong> The queued leads go into the ABM database through{' '}
                            <span className="font-mono text-[10px]">abm_intake</span>, which de-duplicates against everyone
                            already there and blocks anyone on the Do Not Contact list. Their 8-day clock starts here.
                        </li>
                        <li>
                            <strong>The sequence runs.</strong> Day 1 LinkedIn invite, day 2 WhatsApp intro, day 3 LinkedIn
                            message once accepted, days 4 to 5 a call, day 6 follow-up, day 8 final, then parked for 60 days.
                        </li>
                    </ol>
                </div>

                <div>
                    <p className="font-bold text-text-primary mb-1.5">How to track it</p>
                    <ul className="space-y-1.5">
                        <li>
                            <strong>Recent requests</strong>, just below this form, shows every queue with its status:{' '}
                            <span className="font-mono text-[10px]">queued</span> →{' '}
                            <span className="font-mono text-[10px]">sourcing</span> →{' '}
                            <span className="font-mono text-[10px]">running</span> →{' '}
                            <span className="font-mono text-[10px]">completed</span>. A CSV request shows its row count and 0 credits.
                        </li>
                        <li>
                            <strong>Outreach by person</strong> is where you watch it day to day. Each person has six
                            progress squares, one per planned touch; they turn green as each is sent. Hover one to see which
                            day and channel it is. The Day column is where they are in the 8 days.
                        </li>
                        <li>
                            <strong>Replies</strong> sort to the top of that table automatically, with the intent shown as
                            interested, later, question or not interested. A reply on any channel stops every channel at once.
                        </li>
                        <li>
                            <strong>Target accounts</strong> rolls the same data up by company, for when you want the
                            account view rather than the person view.
                        </li>
                        <li>
                            Use the <strong>search and campaign filter</strong> on the outreach panel to follow one campaign
                            at a time once you are running more than one.
                        </li>
                    </ul>
                </div>
            </div>
        </div>
    );
}
