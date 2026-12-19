import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronDown, ChevronUp, DoorOpen, LockKeyhole, Users, UserMinus } from 'lucide-react';
import { call, joinLink, type GuestsView } from './api';

type Guest = GuestsView['list'][number];
type Decision = 'admit' | 'deny' | 'remove';
type Confirmation = { guests: Guest[]; decision: Decision };

export function CallConfirm({ title, children, action, onCancel, onConfirm }: {
    title: string; children: ReactNode; action: string; onCancel: () => void; onConfirm: () => void;
}) {
    const ref = useRef<HTMLDialogElement>(null);
    useEffect(() => {
        const dialog = ref.current!;
        dialog.showModal();
        return () => dialog.close();
    }, []);
    return <dialog ref={ref} className="mc-confirm" aria-label={title} onCancel={onCancel}>
        <h2>{title}</h2>
        <p>{children}</p>
        <div><button onClick={onCancel}>Cancel</button><button className="mc-primary" onClick={onConfirm}>{action}</button></div>
    </dialog>;
}

function RequestName({ guest, first = false }: { guest: Guest; first?: boolean }) {
    const [now, setNow] = useState(Date.now);
    useEffect(() => {
        const timer = setInterval(() => setNow(Date.now()), 1000);
        return () => clearInterval(timer);
    }, []);
    const seconds = Math.max(0, Math.floor((now - Date.parse(guest.askedAt)) / 1000));
    return <span className="mc-name">
        <strong title={guest.name}>{guest.name}</strong>
        <small>{first ? 'Wants to join' : 'External guest'} · <time>{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}</time></small>
    </span>;
}

function Avatar({ guest }: { guest: Guest }) {
    return <span className="mc-avatar" aria-hidden>{guest.name.split(/\s+/).slice(0, 2).map(w => [...w][0]).join('').toUpperCase()}</span>;
}

export function useAdmissions(endpoint: string | undefined, peopleOpen: boolean, openPeople: () => void) {
    const [list, setList] = useState<Guest[]>([]);
    const [path, setPath] = useState<string | null>(null);
    const [expanded, setExpanded] = useState(false);
    const [confirm, setConfirm] = useState<Confirmation | null>(null);
    const [busy, setBusy] = useState(false);
    const [notice, setNotice] = useState('');
    const [offline, setOffline] = useState(false);
    const box = useRef<HTMLDivElement>(null);
    const trigger = useRef<HTMLButtonElement>(null);
    const waiting = list.filter(g => g.state === 'waiting');
    const first = waiting[0];

    useEffect(() => {
        if (!endpoint || busy) return;
        let active = true;
        let timer: ReturnType<typeof setTimeout>;
        async function refresh(url: string) {
            const r = await call<{ guests: GuestsView }>(url, undefined, { timeoutMs: 10000 });
            if (!active) return;
            setOffline(!r.ok);
            if (r.ok) {
                setList(r.guests.list);
                setPath(r.guests.path);
                if (!r.guests.list.some(g => g.state === 'waiting')) setExpanded(false);
            }
            timer = setTimeout(() => void refresh(url), r.ok ? 3000 : 6000);
        }
        void refresh(endpoint);
        return () => { active = false; clearTimeout(timer); };
    }, [endpoint, busy]);

    useEffect(() => {
        if (!notice) return;
        const timer = setTimeout(() => setNotice(''), 4000);
        return () => clearTimeout(timer);
    }, [notice]);

    function collapse() {
        setExpanded(false);
        requestAnimationFrame(() => trigger.current?.focus());
    }
    useEffect(() => {
        if (!expanded || confirm) return;
        const away = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setExpanded(false); };
        const escape = (e: KeyboardEvent) => { if (e.key === 'Escape') collapse(); };
        document.addEventListener('pointerdown', away);
        document.addEventListener('keydown', escape);
        return () => {
            document.removeEventListener('pointerdown', away);
            document.removeEventListener('keydown', escape);
        };
    }, [expanded, confirm]);

    async function decide({ guests, decision }: Confirmation) {
        if (!endpoint || busy) return;
        setConfirm(null);
        setBusy(true);
        setNotice('');
        const bulk = guests.length > 1;
        const r = await call<{ changed: string[] }>(endpoint, bulk
            ? { action: 'guest_admit_many', guestIds: guests.map(g => g.id) }
            : { action: 'guest_decide', guestId: guests[0].id, decision }, { timeoutMs: 15000 });
        setBusy(false);
        if (!r.ok) { setNotice(r.error); return; }
        const changed = new Set(r.changed);
        if (waiting.every(g => changed.has(g.id))) setExpanded(false);
        setList(old => old.filter(g => !changed.has(g.id)));
        const name = guests[0].name;
        setNotice(bulk ? `Let in ${changed.size} of ${guests.length} guests` :
            decision === 'deny' ? `Declined ${name}` : decision === 'remove' ? `Removed ${name}` : `Let in ${name}`);
    }

    function actions(g: Guest, primary = false) {
        return <>
            <button disabled={busy} className="mc-decline" onClick={() => setConfirm({ guests: [g], decision: 'deny' })}>Decline</button>
            <button disabled={busy} className="mc-primary" onClick={() => void decide({ guests: [g], decision: 'admit' })}>
                {primary && <DoorOpen />} Let in
            </button>
        </>;
    }

    const queue = first && <section className="mc-queue" aria-label="Waiting to join">
        <div className="mc-queue-title">
            <strong>Waiting to join <span>{waiting.length}</span></strong>
            {!peopleOpen && <><small><LockKeyhole /> Team only</small>
                <button autoFocus aria-label="Collapse waiting list" onClick={collapse}><ChevronUp /></button></>}
        </div>
        <ul>{waiting.map(g => <li key={g.id}>
            <Avatar guest={g} /><RequestName guest={g} />{actions(g)}
        </li>)}</ul>
        {(!peopleOpen || waiting.length > 1) && <div className="mc-queue-end">
            {!peopleOpen && <button onClick={() => { setExpanded(false); openPeople(); }}><Users /> Open People</button>}
            {waiting.length > 1 && <button disabled={busy} className="mc-bulk" onClick={() => setConfirm({ guests: waiting, decision: 'admit' })}>Let everyone in</button>}
        </div>}
    </section>;

    const header = first && <div ref={box} className="mc-requests">
        <div key={first.id} className={'mc-summary' + (peopleOpen ? ' mc-compact' : '')} hidden={expanded && !peopleOpen}>
            <button ref={trigger} aria-label={`${waiting.length} waiting, ${first.name}`} aria-expanded={expanded || peopleOpen}
                onClick={() => peopleOpen ? openPeople() : setExpanded(true)}>
                <Avatar guest={first} />
                {peopleOpen ? waiting.slice(1, 3).map(g => <Avatar key={g.id} guest={g} />) : <RequestName guest={first} first />}
                <span className="mc-mobile-count">{waiting.length} waiting</span>
            </button>
            {!peopleOpen && <>
                {actions(first, true)}
                <button aria-label="Show waiting list" onClick={() => setExpanded(true)}>
                    {waiting.length > 1 && <span>{waiting.length} waiting</span>}<ChevronDown />
                </button>
            </>}
        </div>
        {expanded && !peopleOpen && queue}
    </div>;

    const selection = confirm?.guests ?? [];
    const bulk = confirm?.decision === 'admit';
    const verb = confirm?.decision === 'remove' ? 'Remove' : 'Decline';
    const feedback = <>
        <span className="sr-only" role="status">{waiting.length ? `${waiting.length} waiting to join` : ''}</span>
        {(notice || offline) && <div className="mc-notice" role="status">{notice || 'Guest list unavailable. Retrying…'}</div>}
        {confirm && <CallConfirm title={bulk ? `Let all ${selection.length} guests in?` : `${verb} ${selection[0].name}?`}
            action={bulk ? 'Let all in' : verb} onCancel={() => setConfirm(null)} onConfirm={() => void decide(confirm)}>
            {bulk ? `${new Intl.ListFormat('en').format(selection.map(g => g.name))} will join this meeting.`
                : confirm.decision === 'deny' ? 'This guest will need to ask again to join.' : 'This guest will be disconnected and will need to ask again to join.'}
        </CallConfirm>}
    </>;

    function removeButton(identity: string) {
        const guest = list.find(g => g.state === 'admitted' && identity === 'guest-' + g.id);
        return guest && <button className="mc-remove" disabled={busy} aria-label={'Remove ' + guest.name} title="Remove guest"
            onClick={() => setConfirm({ guests: [guest], decision: 'remove' })}><UserMinus size={18} /></button>;
    }
    return { guestLink: path ? joinLink(path) : undefined, header, queue: peopleOpen && queue, feedback, removeButton };
}
