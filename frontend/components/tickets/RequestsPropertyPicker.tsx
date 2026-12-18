'use client';

import { useId, useRef, useState } from 'react';
import { Building2, Check, ChevronDown, Search, X } from 'lucide-react';
import ModalPortal from '@/frontend/components/ui/ModalPortal';

interface RequestsPropertyPickerProps {
    properties: { id: string; name: string; code: string }[];
    selectedId: string;
    onChange: (id: string) => void;
}

const allProperties = { id: 'all', name: 'All properties', code: '' };

export default function RequestsPropertyPicker({ properties, selectedId, onChange }: RequestsPropertyPickerProps) {
    const dialog = useRef<HTMLDialogElement>(null);
    const titleId = useId();
    const [query, setQuery] = useState('');
    const search = query.trim().toLowerCase();
    const matches = properties.filter(({ name, code }) => `${name} ${code ?? ''}`.toLowerCase().includes(search));
    const selectedName = selectedId === 'all' ? allProperties.name : properties.find(({ id }) => id === selectedId)?.name ?? 'Select property';

    return (
        <>
            <button type="button" aria-haspopup="dialog" aria-label={`Select property, ${selectedName}`} onClick={() => dialog.current?.showModal()}
                className="flex min-h-12 w-full items-center gap-2 rounded-xl border border-border bg-surface px-2.5 py-1.5 text-left text-text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary">
                <span className="grid size-7 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary"><Building2 className="size-4" aria-hidden="true" /></span>
                <span className="min-w-0 flex-1 truncate text-sm font-semibold">{selectedName}</span>
                <ChevronDown className="size-4 shrink-0 text-text-secondary" aria-hidden="true" />
            </button>
            <ModalPortal>
                <dialog ref={dialog} aria-labelledby={titleId} onClose={() => setQuery('')}
                    onClick={(event) => { if (event.target === event.currentTarget) event.currentTarget.close(); }}
                    onKeyDown={(event) => {
                        if (event.key === 'Escape') {
                            event.preventDefault();
                            event.currentTarget.close();
                        }
                    }}
                    className="fixed inset-x-0 bottom-0 top-auto m-0 mx-auto w-full max-w-md overflow-hidden rounded-t-2xl border border-border bg-surface p-0 text-text-primary shadow-2xl backdrop:bg-slate-950/40 sm:inset-0 sm:m-auto sm:rounded-2xl">
                    <div className="flex h-[min(72dvh,32rem)] flex-col pb-[env(safe-area-inset-bottom)]">
                        <div className="shrink-0 border-b border-border px-4 pb-3 pt-2">
                            <div className="mb-1 flex items-center justify-between gap-3">
                                <h2 id={titleId} className="font-display text-lg font-semibold">Select property</h2>
                                <button type="button" onClick={() => dialog.current?.close()} aria-label="Close property picker"
                                    className="grid size-11 shrink-0 place-items-center rounded-xl text-text-secondary hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary">
                                    <X className="size-5" aria-hidden="true" />
                                </button>
                            </div>
                            <label className="relative block">
                                <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-text-secondary" aria-hidden="true" />
                                <input type="search" aria-label="Search properties" placeholder="Search properties" value={query} onChange={(event) => setQuery(event.target.value)}
                                    className="h-11 w-full rounded-xl border border-border bg-background pl-9 pr-3 text-base outline-none placeholder:text-text-secondary focus:border-primary focus:ring-2 focus:ring-primary/25" />
                            </label>
                        </div>
                        <ul className="min-h-0 space-y-1 overflow-y-auto overscroll-contain p-2">
                            {[allProperties, ...matches].map(({ id, name, code }) => (
                                <li key={id}>
                                    <button type="button" aria-pressed={id === selectedId}
                                        onClick={() => {
                                            dialog.current?.close();
                                            if (id !== selectedId) onChange(id);
                                        }}
                                        className="flex min-h-11 w-full items-center gap-3 rounded-xl px-3 py-2 text-left hover:bg-muted focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary aria-pressed:bg-primary/10">
                                        <Building2 className="size-4 shrink-0 text-primary" aria-hidden="true" />
                                        <span className="min-w-0 flex-1 break-words text-sm font-semibold">
                                            {name}
                                            {code && <span className="block text-xs font-normal text-text-secondary">{code}</span>}
                                        </span>
                                        {id === selectedId && <Check className="size-4 shrink-0 text-primary" aria-hidden="true" />}
                                    </button>
                                </li>
                            ))}
                            {matches.length === 0 && <li role="status" className="px-3 py-4 text-sm text-text-secondary">No properties found.</li>}
                        </ul>
                    </div>
                </dialog>
            </ModalPortal>
        </>
    );
}
