'use client';

import React from 'react';
import { CheckCircle2, Circle, XCircle, Clock } from 'lucide-react';

/**
 * What a campaign request's status actually means, and where it has reached.
 *
 * "queued" on its own says nothing about whether anything is happening, so
 * this spells out the stages, which one it is on, and what is blocking the
 * next one. Opened by clicking the status chip.
 */

export interface RequestDetail {
    id: string;
    campaign_name: string;
    intent?: string | null;
    lead_source?: string;
    csv_filename?: string | null;
    csv_row_count?: number | null;
    outreach_band: string;
    outreach_max?: number;
    estimated_credits: number | null;
    status: string;
    status_detail?: string | null;
    requested_at: string;
    started_at?: string | null;
    completed_at?: string | null;
    result?: { make_execution_id?: string | null; leads_sent?: number } | null;
}

type StageState = 'done' | 'current' | 'blocked' | 'todo';

interface Stage {
    key: string;
    label: string;
    state: StageState;
    note: string;
}

/**
 * The pipeline a request travels, and where this one has got to.
 *
 * The Oppora and CSV paths diverge at stage 2: a CSV already carries its
 * leads, an Oppora request has to have them found first, which is a step
 * outside this app.
 */
export function stagesFor(r: RequestDetail): Stage[] {
    const isCsv = r.lead_source === 'csv';
    const failed = r.status === 'failed';
    const handedOff = ['sourcing', 'running', 'completed'].includes(r.status);
    const done = r.status === 'completed';

    return [
        {
            key: 'queued',
            label: 'Request recorded',
            state: 'done',
            note: `Saved on ${new Date(r.requested_at).toLocaleString()}. Nothing was sent at this point.`,
        },
        {
            key: 'leads',
            label: 'Leads attached',
            state: isCsv || handedOff || done ? 'done' : failed ? 'blocked' : 'current',
            note: isCsv
                ? `${r.csv_row_count ?? 0} rows from ${r.csv_filename || 'an uploaded file'}, validated and stored with the request.`
                : r.csv_row_count
                    ? `${r.csv_row_count} decision makers found with Oppora and stored with the request.`
                    : 'Press Find & run to search Oppora for decision makers in this area. That spends Oppora credits, which is why it waits for a press.',
        },
        {
            key: 'imported',
            label: 'Imported into ABM',
            state: failed ? 'blocked' : done ? 'done' : handedOff ? 'blocked' : 'todo',
            note: failed
                ? r.status_detail || 'The import did not complete.'
                : done
                    ? r.status_detail || 'Imported. abm_intake dropped duplicates and anyone on the Do Not Contact list.'
                    : handedOff
                        // running or sourcing with no completion: the old Make
                        // handoff, whose queue stopped on 1 December.
                        ? 'Stuck: this run was handed to Make, whose queue stopped and never imported it. Press Import now: the leads already found are reused, nothing is scraped or charged again, and LinkedIn is not launched twice.'
                        : isCsv
                            ? 'Ready. Press Run intake to import these leads straight into ABM.'
                            : 'Runs straight after the Oppora search, in the same press.',
        },
        {
            key: 'sequence',
            label: 'Sequence running',
            state: done ? 'done' : 'todo',
            note: 'LinkedIn runs through an Oppora sequence launched by Find & run, starting with the connection request on day 1. WhatsApp is sent hourly by this app from day 2. The phone call on day 4 or 5 is the only manual step.',
        },
    ];
}

const ICONS: Record<StageState, { icon: React.ElementType; cls: string }> = {
    done: { icon: CheckCircle2, cls: 'text-emerald-500' },
    current: { icon: Clock, cls: 'text-blue-500' },
    blocked: { icon: XCircle, cls: 'text-amber-500' },
    todo: { icon: Circle, cls: 'text-text-secondary' },
};

export default function AbmRequestDetail({ request }: { request: RequestDetail }) {
    const stages = stagesFor(request);

    return (
        <div className="rounded-xl border border-border bg-surface-elevated p-4 space-y-3">
            {request.intent && (
                <p className="text-xs text-text-primary italic border-l-2 border-border pl-2.5">
                    &ldquo;{request.intent}&rdquo;
                </p>
            )}

            <ol className="space-y-2.5">
                {stages.map((s) => {
                    const { icon: Icon, cls } = ICONS[s.state];
                    return (
                        <li key={s.key} className="flex gap-2.5">
                            <Icon className={`w-4 h-4 shrink-0 mt-0.5 ${cls}`} />
                            <div className="min-w-0">
                                <p className={`text-xs font-bold ${s.state === 'todo' ? 'text-text-secondary' : 'text-text-primary'}`}>
                                    {s.label}
                                    {s.state === 'current' && <span className="ml-1.5 font-medium text-blue-500">in progress</span>}
                                    {s.state === 'blocked' && <span className="ml-1.5 font-medium text-amber-600 dark:text-amber-400">blocked</span>}
                                </p>
                                <p className="text-xs text-text-secondary mt-0.5">{s.note}</p>
                            </div>
                        </li>
                    );
                })}
            </ol>

            <div className="pt-2.5 border-t border-border grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
                <div>
                    <p className="text-text-secondary">Source</p>
                    <p className="font-bold text-text-primary">
                        {request.lead_source === 'csv' ? 'CSV upload' : 'Oppora'}
                    </p>
                </div>
                <div>
                    <p className="text-text-secondary">People</p>
                    <p className="font-bold text-text-primary">
                        {request.lead_source === 'csv' ? (request.csv_row_count ?? 0) : request.outreach_band}
                    </p>
                </div>
                <div>
                    <p className="text-text-secondary">Est. credits</p>
                    <p className="font-bold text-text-primary">{request.estimated_credits ?? '—'}</p>
                </div>
                <div>
                    <p className="text-text-secondary">Started</p>
                    <p className="font-bold text-text-primary">
                        {request.started_at ? new Date(request.started_at).toLocaleString() : 'not yet'}
                    </p>
                </div>
            </div>

            {request.status_detail && (
                <p className="text-xs text-text-secondary">
                    <span className="font-bold text-text-primary">Last update: </span>
                    {request.status_detail}
                </p>
            )}
        </div>
    );
}
