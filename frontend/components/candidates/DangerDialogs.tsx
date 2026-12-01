'use client';

import React, { useState } from 'react';
import { Archive, Trash2 } from 'lucide-react';
import type { CandidateSheet } from '@/backend/lib/candidates/types';
import { BTN_SECONDARY, Dialog, INPUT, Spinner } from './ui';

/** Typed to confirm a permanent delete of one sheet or of selected records. */
export const PERMANENT_PHRASE = 'DELETE';

/** Red filled button (the tab's other buttons are neutral; this one marks the only irreversible actions). */
export const BTN_DANGER =
    'inline-flex h-10 shrink-0 items-center justify-center gap-x-2 gap-y-2 rounded-xl bg-error px-4 text-sm font-bold text-white transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50';

/** A text box that must match `phrase` exactly before the irreversible action is enabled. */
function PhraseInput({ phrase, value, onChange, id, disabled }: { phrase: string; value: string; onChange: (v: string) => void; id: string; disabled?: boolean }) {
    return (
        <div className="space-y-1.5">
            <label htmlFor={id} className="block text-sm text-text-secondary">
                Type <span className="font-mono font-semibold text-text-primary">{phrase}</span> to confirm
            </label>
            <input
                id={id} value={value} onChange={e => onChange(e.target.value)} disabled={disabled}
                autoComplete="off" autoCapitalize="characters" spellCheck={false} className={INPUT}
            />
        </div>
    );
}

/** Archiving a sheet keeps its records and history restorable. */
export function DeleteSheetDialog({ sheet, open, busy, onClose, onMoveToDeleted }: {
    sheet: CandidateSheet | null;
    open: boolean;
    busy: 'soft' | 'permanent' | null;
    onClose: () => void;
    onMoveToDeleted: () => void;
}) {
    return <Dialog open={open && !!sheet} onClose={() => { if (!busy) onClose(); }}
        labelId="delete-sheet-title" size="md" title="Archive this sheet?"
        description={sheet?.name}
        footer={<>
            <button type="button" onClick={onClose} disabled={!!busy} className={BTN_SECONDARY}>Cancel</button>
            <button type="button" onClick={onMoveToDeleted} disabled={!!busy} className={BTN_SECONDARY}>
                {busy ? <Spinner /> : <Archive className="h-4 w-4" />}Move to deleted
            </button>
        </>}>
        <p className="text-sm text-text-secondary">Its records are hidden from search. You can restore the sheet from Show deleted. Recruitment history is retained.</p>
    </Dialog>;
}

/** A permanent action confirmed by typing `phrase`: "Clear all candidate data", deleting selected records for good. */
export function TypedConfirmDialog({
    open, title, children, phrase, confirmText, busy, onClose, onConfirm, labelId,
}: {
    open: boolean;
    title: string;
    children: React.ReactNode;
    phrase: string;
    confirmText: string;
    busy: boolean;
    onClose: () => void;
    onConfirm: () => void;
    labelId: string;
}) {
    const [typed, setTyped] = useState('');
    const ready = typed.trim() === phrase;
    return (
        <Dialog
            open={open}
            onClose={() => { if (!busy) onClose(); }}
            labelId={labelId}
            size="md"
            title={title}
            footer={
                <>
                    <button type="button" onClick={onClose} disabled={busy} className={BTN_SECONDARY}>Cancel</button>
                    <button type="button" onClick={onConfirm} disabled={!ready || busy} className={BTN_DANGER}>
                        {busy ? <Spinner /> : <Trash2 className="h-4 w-4" />}{confirmText}
                    </button>
                </>
            }
        >
            <div className="space-y-4">
                <div className="text-sm leading-relaxed text-text-secondary">{children}</div>
                <PhraseInput id={`${labelId}-phrase`} phrase={phrase} value={typed} onChange={setTyped} disabled={busy} />
            </div>
        </Dialog>
    );
}
