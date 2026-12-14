'use client';

import { useState } from 'react';
import { Paperclip } from 'lucide-react';
import { Button } from '@/frontend/components/ui/button';
import type { Upload } from '@/frontend/components/pettyCash/workflowTypes';
import type { Claim, EvidenceChange } from '@/frontend/lib/reimbursements/monthly';
import { day } from './ClaimProgress';

export default function ExpenseEvidence({ claim, own, canRequest, busy, orgId, onAction, onUpload }: {
    claim: Claim; own: boolean; canRequest: boolean; busy: boolean; orgId: string;
    onAction: (change: EvidenceChange) => void;
    onUpload: (file: File, onUploaded: (upload: Upload) => void) => void;
}) {
    const [requesting, setRequesting] = useState(false);
    const [notes, setNotes] = useState<Record<number, string>>({});
    const [files, setFiles] = useState<Record<string, Upload>>({});
    const requests = claim.expense_evidence_requests ?? [];
    const waiting = new Set(requests.filter(item => !item.response).map(item => item.expense_index));
    const canUpload = own && claim.status === 'submitted';
    const uploads = requests.flatMap(item => !item.response && files[item.id]
        ? [{ request_id: item.id, bill_upload_id: files[item.id].upload_id }] : []);
    const options = claim.expenses.map((row, index) => ({ row, index })).filter(item => !waiting.has(item.index));
    if (requests.length === 0 && !canRequest) return null;

    return <section aria-label="Supporting documents" className="space-y-3 rounded-xl border border-border bg-surface p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-base font-semibold text-text-primary">Supporting documents</h3>
            {canRequest && options.length > 0 && <Button type="button" size="sm" variant="solid" disabled={busy} aria-expanded={requesting}
                onClick={() => { setRequesting(!requesting); setNotes({}); }}>{requesting ? 'Cancel request' : 'Request documents'}</Button>}
        </div>
        {canRequest && requesting && <form className="space-y-3" onSubmit={event => {
            event.preventDefault();
            onAction({ action: 'request_evidence', expenses: options.filter(({ index }) => index in notes).map(({ index }) => ({ expense_index: index, note: notes[index] })) });
        }}>
            <fieldset disabled={busy} className="space-y-2">
                <legend className="mb-2 text-sm text-text-secondary">Select the expenses that need documents.</legend>
                {options.map(({ row, index }) => <div key={index} className="space-y-2 rounded-lg border border-border p-3">
                    <label className="flex items-start gap-2 text-sm font-medium">
                        <input type="checkbox" className="mt-1 size-4 accent-primary" checked={index in notes} onChange={event => {
                            const checked = event.target.checked;
                            setNotes(current => {
                                const next = { ...current };
                                if (checked) next[index] = ''; else delete next[index];
                                return next;
                            });
                        }} />
                        <span>#{index + 1} {row.title} · {row.expense_date}</span>
                    </label>
                    {index in notes && <label className="grid gap-1 text-xs text-text-secondary">Note for expense #{index + 1} (optional)
                        <textarea rows={2} maxLength={1000} value={notes[index]} onChange={event => setNotes(current => ({ ...current, [index]: event.target.value }))}
                            className="w-full resize-y rounded-lg border border-border bg-surface px-3 py-2 text-sm text-text-primary focus-visible:outline-primary" />
                    </label>}
                </div>)}
            </fieldset>
            <Button type="submit" size="sm" disabled={busy || !options.some(({ index }) => index in notes)}>Send request</Button>
        </form>}

        {requests.length > 0 && <ul className="divide-y divide-border">
            {requests.map(item => <li key={item.id} className="space-y-1.5 py-3">
                <p className="text-sm font-semibold">#{item.expense_index + 1} {claim.expenses[item.expense_index]?.title}</p>
                <p className="text-xs text-text-secondary">Requested {day(item.requested_at)}{item.response && ` · Uploaded ${day(item.response.uploaded_at)}`}</p>
                <p className="whitespace-pre-wrap break-words text-sm text-text-secondary">{item.note || 'Upload a bill or supporting document for this expense.'}</p>
                {item.response ? <a className="inline-flex max-w-full items-center gap-1.5 break-all text-sm font-medium text-primary hover:underline" target="_blank" rel="noreferrer"
                    href={`/api/reimbursements/monthly?${new URLSearchParams({ org_id: orgId, claim_id: claim.id, bill_id: item.response.bill_upload_id })}`}>
                    <Paperclip className="size-4 shrink-0" /> {item.response.bill_file_name}
                </a> : canUpload ? <label className="grid gap-1 text-xs font-medium text-text-secondary">{files[item.id]?.file_name ? `Selected: ${files[item.id].file_name}` : 'Upload a PDF or photo up to 4 MB'}
                    <input type="file" accept="application/pdf,image/png,image/jpeg,image/webp" disabled={busy} aria-label={`Upload document for expense #${item.expense_index + 1}`}
                        className="w-full text-sm file:mr-2 file:rounded-md file:border-0 file:bg-surface-elevated file:px-2 file:py-1.5 file:text-text-primary"
                        onChange={event => {
                            const file = event.currentTarget.files?.[0];
                            event.currentTarget.value = '';
                            if (file) onUpload(file, upload => setFiles(current => ({ ...current, [item.id]: upload })));
                        }} />
                </label> : <p className="text-xs text-text-secondary">{claim.status === 'submitted' ? 'Waiting for the submitter' : 'No document uploaded'}</p>}
            </li>)}
        </ul>}
        {canUpload && uploads.length > 0 && <Button type="button" size="sm" disabled={busy} onClick={() => onAction({ action: 'provide_evidence', uploads })}>Submit documents</Button>}
    </section>;
}
