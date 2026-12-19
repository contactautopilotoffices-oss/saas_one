'use client';

import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion, MotionConfig, useReducedMotion } from 'framer-motion';
import { Calendar, CircleHelp, Loader2, Pause, Play, Sparkle, X } from 'lucide-react';
import LobbyDevices, { type Devices } from './LobbyDevices';
import './guest-lobby.css';

const defaults = ['/guest-lobby/reception.webp', '/guest-lobby/boardroom.webp', '/guest-lobby/lounge.webp'];

function Slideshow({ images }: { images: string[] }) {
    const reduce = useReducedMotion();
    const [paused, setPaused] = useState<boolean>();
    const [index, setIndex] = useState(0);
    const [failed, setFailed] = useState<string[]>([]);
    const available = images.filter(url => !failed.includes(url));
    const slides = available.length ? available : defaults.filter(url => !failed.includes(url));
    const current = slides[index % slides.length];
    const next = slides[(index + 1) % slides.length];
    const stopped = (paused ?? reduce) || slides.length < 2;

    useEffect(() => {
        if (stopped) return;
        const preload = new Image();
        preload.src = next;
        let active = true;
        const timer = setTimeout(async () => {
            try {
                await preload.decode();
                if (active) setIndex(i => i + 1);
            } catch {
                if (active) setFailed(list => [...list, next]);
            }
        }, 8000);
        return () => { active = false; clearTimeout(timer); };
    }, [next, stopped]);

    return <>
        <div className="gl-backdrop" aria-hidden="true">
            <AnimatePresence initial={false}>
                {current && <motion.img key={current} src={current} alt=""
                    onError={() => setFailed(list => [...list, current])}
                    initial={{ x: '10%', opacity: 0 }} animate={{ x: 0, opacity: 1 }} exit={{ x: '-10%', opacity: 0 }}
                    transition={{ duration: reduce ? 0 : 1.5, ease: 'easeInOut' }}
                    style={{ animationPlayState: stopped ? 'paused' : 'running' }} />}
            </AnimatePresence>
        </div>
        {slides.length > 1 && <button type="button" className="gl-pause" aria-label={stopped ? 'Play slideshow' : 'Pause slideshow'}
            onClick={() => setPaused(!stopped)}>{stopped ? <Play /> : <Pause />}</button>}
    </>;
}

type Props = {
    meeting: { title: string; hostName: string; scheduledFor: string | null };
    backgrounds: string[];
    name: string;
    setName: (name: string) => void;
    devices: Devices;
    setDevices: React.Dispatch<React.SetStateAction<Devices>>;
    waiting: boolean;
    busy: boolean;
    error: string | null;
    onAction: () => void;
    preview?: boolean;
};

export default function GuestLobby({ meeting, backgrounds, name, setName, devices, setDevices, waiting, busy, error, onAction, preview }: Props) {
    const help = useRef<HTMLDialogElement>(null);
    const date = meeting.scheduledFor && new Date(meeting.scheduledFor);
    return <MotionConfig reducedMotion="user">
        <main className="guest-lobby">
            <Slideshow images={backgrounds} />
            <header>
                <div className="gl-logo"><img src="/guest-lobby/autopilot.png" alt="Autopilot" /></div>
                <button type="button" onClick={() => help.current?.showModal()}><CircleHelp /> Help</button>
            </header>
            <dialog ref={help} aria-label="Joining a meeting">
                <button type="button" aria-label="Close help" onClick={() => help.current?.close()}><X /></button>
                <strong>Joining a meeting</strong>
                <p>Enter your name and ask to join. Keep this window open until the host lets you in.</p>
                <p>Allow camera and microphone access in your browser’s site settings, then use Device settings to select them. You can also join with both off.</p>
                <p>Only you can see your preview. Meeting audio is recorded for notes after you join.</p>
            </dialog>
            <section className="gl-info">
                <h1>{meeting.title}</h1>
                {date && <p><Calendar />{date.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })} · {date.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', timeZoneName: 'short' })}</p>}
                <div>Hosted by <strong>{meeting.hostName}</strong></div>
            </section>
            <form className="gl-card" onSubmit={e => { e.preventDefault(); if (!busy && (waiting || name.trim().length >= 2)) onAction(); }}>
                <h2 aria-live="polite">{waiting ? 'Waiting to be admitted' : 'Join as a guest'}</h2>
                <LobbyDevices devices={devices} setDevices={setDevices} name={name} />
                <motion.div key={String(waiting)} initial={{ opacity: 0, y: 5 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: .3 }}>
                    {waiting ? <div className="gl-wait" role="status">
                        <Loader2 /><strong>Your request has been sent.</strong>
                        <span>Waiting as {name}. Keep this window open.</span>
                    </div> : <label><strong>Your name</strong>
                        <input value={name} onChange={e => setName(e.target.value)} disabled={busy} maxLength={60}
                            minLength={2} required autoComplete="name" placeholder="Enter your name" />
                    </label>}
                    <div className="gl-notice"><Sparkle /><div><strong>Autopilot intelligence will take notes</strong>
                        <p>This meeting will be recorded.</p></div></div>
                </motion.div>
                {error && <p role="alert">{error}</p>}
                <button className="gl-join" disabled={busy || (!waiting && !preview && name.trim().length < 2)}>
                    {busy && <Loader2 />}{preview ? 'Close preview' : waiting ? 'Cancel request' : 'Ask to join'}
                </button>
                <p className="gl-caption">The host will let you in.</p>
            </form>
        </main>
    </MotionConfig>;
}
