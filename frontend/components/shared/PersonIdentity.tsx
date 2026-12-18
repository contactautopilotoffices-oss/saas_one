'use client';

import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

export interface IdentityPerson { id: string; full_name?: string | null; email?: string | null; phone?: string | null; employee_code?: string | null; designation?: string | null; department?: string | null }

/** Org-wide lookup: any internal member of a shared organisation. Petty cash passes its own, tighter one. */
export const PEOPLE_IDENTITY_ENDPOINT = '/api/people/identity';
export const PETTY_CASH_IDENTITY_ENDPOINT = '/api/petty-cash/identity';

/** Looked-up people for this session, so reopening a name or seeing it on another row costs nothing. */
const cache = new Map<string, Promise<IdentityPerson>>();
const lookup = (endpoint: string, orgId: string | null | undefined, userId: string) => {
    const key = `${endpoint}:${orgId || ''}:${userId}`;
    if (!cache.has(key)) {
        const query = new URLSearchParams({ user_id: userId, ...(orgId ? { organization_id: orgId } : {}) });
        const p = fetch(`${endpoint}?${query}`).then(async response => {
            const body = await response.json().catch(() => ({}));
            if (!response.ok) throw new Error(body?.error || 'Could not load details');
            return body.person as IdentityPerson;
        });
        p.catch(() => cache.delete(key)); // let a failed lookup be tried again
        cache.set(key, p);
    }
    return cache.get(key)!;
};

/**
 * A person's name that opens a small card with who they are (contact and HR details) when clicked.
 * Without a user id it is plain text, so "Treasury / Finance" and similar labels stay as they are.
 * `endpoint` picks who may be looked up; petty cash passes its own with `orgId`.
 */
export default function PersonIdentity({ userId, name, orgId, endpoint = PEOPLE_IDENTITY_ENDPOINT, className = '' }: { userId?: string | null; name: string; orgId?: string | null; endpoint?: string; className?: string }) {
    const button = useRef<HTMLButtonElement>(null);
    const card = useRef<HTMLDivElement>(null);
    const [at, setAt] = useState<{ top: number; left: number } | null>(null);
    const [person, setPerson] = useState<IdentityPerson | null>(null);
    const [error, setError] = useState('');

    useEffect(() => {
        if (!at) return;
        const close = (e: Event) => {
            if (e.type === 'keydown' && (e as KeyboardEvent).key !== 'Escape') return;
            if (e.type === 'mousedown' && (card.current?.contains(e.target as Node) || button.current?.contains(e.target as Node))) return;
            setAt(null);
        };
        // The card is placed once, so it closes when the page moves under it.
        document.addEventListener('mousedown', close);
        document.addEventListener('keydown', close);
        window.addEventListener('scroll', close, true);
        window.addEventListener('resize', close);
        return () => {
            document.removeEventListener('mousedown', close);
            document.removeEventListener('keydown', close);
            window.removeEventListener('scroll', close, true);
            window.removeEventListener('resize', close);
        };
    }, [at]);

    if (!userId || (endpoint === PETTY_CASH_IDENTITY_ENDPOINT && !orgId)) return <span className={className}>{name}</span>;

    const open = (event: React.MouseEvent) => {
        event.stopPropagation(); // a name inside a clickable row opens the card, not the row
        if (at) { setAt(null); return; }
        const rect = button.current!.getBoundingClientRect();
        const width = 288;
        setAt({ top: rect.bottom + 6, left: Math.max(8, Math.min(rect.left, window.innerWidth - width - 8)) });
        setError('');
        lookup(endpoint, orgId, userId).then(setPerson, e => setError(e instanceof Error ? e.message : 'Could not load details'));
    };

    const rows: [string, string | null | undefined][] = person
        ? [['Email', person.email], ['Phone', person.phone], ['Employee code', person.employee_code], ['Designation', person.designation], ['HR department', person.department]]
        : [];

    return (
        <>
            <button
                ref={button}
                type="button"
                className={`cursor-pointer underline decoration-dotted underline-offset-2 hover:text-primary ${className}`}
                title={`Check who ${name} is`}
                aria-haspopup="dialog"
                aria-expanded={!!at}
                onClick={open}
            >
                {name}
            </button>
            {at && createPortal(
                <div
                    ref={card}
                    role="dialog"
                    aria-label={`${name} identity`}
                    onClick={e => e.stopPropagation()} // React passes portal clicks up to a clickable row; keep them here
                    style={{ top: at.top, left: at.left, width: 288 }}
                    className="fixed z-[1000] rounded-xl border border-border bg-white p-3 text-left text-xs text-slate-700 shadow-lg dark:bg-[#161b22] dark:text-slate-200"
                >
                    <p className="mb-2 text-sm font-semibold text-slate-900 dark:text-white">{person?.full_name || name}</p>
                    {error ? <p role="alert" className="text-red-600">{error}</p>
                        : !person ? <p className="text-text-secondary">Loading…</p>
                        : (
                            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
                                {rows.map(([label, value]) => (
                                    <div key={label} className="contents">
                                        <dt className="text-text-secondary">{label}</dt>
                                        <dd className="break-all">{value || 'Not on record'}</dd>
                                    </div>
                                ))}
                            </dl>
                        )}
                </div>,
                document.body
            )}
        </>
    );
}
